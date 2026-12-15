import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { EventEmitter } from 'node:events';

import { generatePersona, resolveMentions, isReservedHandle } from '../persona.js';
import { DiscordStore } from '../store.js';
import { apply as applyHost } from '../index.js';

function makeTempDir() {
  return mkdtempSync(join(tmpdir(), 'dsh-discord-audit-'));
}

test('H01: concurrent load() shares single loadPromise and never overwrites existing disk state', async () => {
  const dir = makeTempDir();
  try {
    const p = join(dir, 'state.json');
    const s0 = new DiscordStore(p);
    await s0.ensurePersonas(['s-old']);
    await s0.createGroup({ name: 'existing', memberIds: ['s-old'] });

    const s1 = new DiscordStore(p);
    const [r1, r2] = await Promise.all([
      s1.ensurePersonas(['s-new']),
      s1.createGroup({ name: 'second', memberIds: ['s-new'] }),
    ]);
    assert.ok(r1['s-new']);
    assert.ok(r2.id);
    assert.equal(s1.groups.size, 2);
    assert.ok(s1.getPersona('s-old'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('H02: corrupt JSON fails closed and preserves original file without overwriting', async () => {
  const dir = makeTempDir();
  try {
    const p = join(dir, 'state.json');
    writeFileSync(p, '{broken json', 'utf8');
    const s = new DiscordStore(p);
    await assert.rejects(() => s.ensurePersonas(['s1']), /Corrupt JSON/);
    assert.equal(readFileSync(p, 'utf8'), '{broken json');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('H03: write failure rejects caller, rolls back memory, and does not emit events', async () => {
  const dir = makeTempDir();
  try {
    const roSub = join(dir, 'ro');
    const p = join(roSub, 'state.json');
    const s = new DiscordStore(p);
    await s.ensurePersonas(['s1']);
    chmodSync(roSub, 0o500);
    let emitted = 0;
    s.subscribe(() => { emitted += 1; });
    try {
      await assert.rejects(() => s.createGroup({ name: 'fail-group', memberIds: ['s1'] }));
      assert.equal(s.groups.size, 0);
      assert.equal(emitted, 0);
    } finally {
      chmodSync(roSub, 0o700);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('H06: sending own agent message does NOT advance delivered cursor over pending messages from others', async () => {
  const dir = makeTempDir();
  try {
    const p = join(dir, 'state.json');
    const s = new DiscordStore(p);
    await s.ensurePersonas(['a1', 'a2']);
    const g = await s.createGroup({ name: 'dev', memberIds: ['a1', 'a2'] });
    const u = await s.appendMessage({ groupId: g.id, senderType: 'user', senderName: 'You', content: 'hi a1', mentions: [] });
    await s.appendMessage({ groupId: g.id, senderType: 'agent', senderSessionId: 'a1', senderName: 'A1', content: 'my msg', mentions: [] });
    const unread = s.unreadMessagesForAgent(g.id, 'a1');
    assert.equal(unread.length, 1);
    assert.equal(unread[0].seq, u.message.seq);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M03: two store instances sharing one state.json preserve both mutations via lock + revision reload', async () => {
  const dir = makeTempDir();
  try {
    const p = join(dir, 'state.json');
    const s1 = new DiscordStore(p);
    const s2 = new DiscordStore(p);
    await Promise.all([s1.load(), s2.load()]);
    await s1.createGroup({ name: 'from-p', memberIds: [] });
    await s2.createGroup({ name: 'from-q', memberIds: [] });
    const s3 = new DiscordStore(p);
    await s3.load();
    const names = [...s3.groups.values()].map((g) => g.name).sort();
    assert.deepEqual(names, ['from-p', 'from-q']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M04 & M05: unique non-reserved handles, longest-match multi-word mentions, trailing punctuation', async () => {
  const dir = makeTempDir();
  try {
    const p = join(dir, 'state.json');
    const s = new DiscordStore(p);
    await s.ensurePersonas(['s1', 's2']);
    await s.updatePersona('s1', { name: 'Alice' });
    await s.updatePersona('s2', { name: 'Alice Smith' });
    await assert.rejects(() => s.updatePersona('s2', { name: 'alice' }), /already used/);
    await assert.rejects(() => s.updatePersona('s2', { name: 'all' }), /reserved/);
    await assert.rejects(() => s.updatePersona('s2', { name: 'User' }), /reserved/);
    assert.equal(isReservedHandle('everyone'), true);

    const members = [s.getPersona('s1'), s.getPersona('s2')];
    const mMulti = resolveMentions('Hey @Alice Smith, check @all. Also @User: thanks!', [], members);
    assert.deepEqual(
      mMulti.map((x) => `${x.type}:${x.sessionId || x.name}`),
      ['agent:s2', 'all:all', 'user:User']
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M06: malformed messages in state.json are quarantined without poisoning unread/snapshot', async () => {
  const dir = makeTempDir();
  try {
    const p = join(dir, 'state.json');
    writeFileSync(
      p,
      JSON.stringify({
        version: 1,
        revision: 3,
        personas: { s1: { sessionId: 's1', name: 'Nova' } },
        groups: {
          g1: {
            id: 'g1',
            name: 'test',
            memberIds: ['s1'],
            messages: [
              null,
              { seq: 'bad', content: 'x', senderType: 'user' },
              { id: 'm1', seq: 2, groupId: 'g1', senderType: 'user', senderName: 'You', content: 'valid', mentions: [], createdAt: 1000 },
            ],
          },
        },
      }),
      'utf8'
    );
    const s = new DiscordStore(p);
    await s.load();
    const snap = s.snapshot();
    assert.equal(snap.groups.g1.messages.length, 1);
    assert.equal(s.unreadMessagesForAgent('g1', 's1').length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('H04, H05, H07, H08, M01, M02: Host dispatch, fail-closed auth, no passive preemption, flush-before-cursor, safe rejection containment', async () => {
  const dir = makeTempDir();
  try {
    const storePath = join(dir, 'state.json');
    const routes = new Map();
    let includedToolRegistry = null;
    const cleanups = [];
    const agentsMap = new Map();
    let flushShouldFail = false;
    const fakePeer = { id: 'peer-1', principal: { kind: 'owner' } };

    const fakeCtx = {
      _services: {
        webServer: {
          register(route) {
            routes.set(route.path, route);
            return () => routes.delete(route.path);
          },
        },
        tools: {
          include(registry) {
            includedToolRegistry = registry;
            return () => {
              if (includedToolRegistry === registry) includedToolRegistry = null;
            };
          },
        },
        agents: {
          get: (id) => agentsMap.get(id),
          list: () => [...agentsMap.values()],
        },
        sessions: {
          flush: async () => {
            if (flushShouldFail) throw new Error('flush failed');
            return true;
          },
        },
        sessionController: {
          resolveAgent: async (id) => ({ agent: agentsMap.get(id) }),
        },
      },
      get(k) { return this._services[k]; },
      inject(keys, cb) {
        if (keys.every((k) => this._services[k])) {
          const d = cb({ get: (k) => this._services[k] });
          if (typeof d === 'function') cleanups.push(d);
        }
      },
      on() { return () => {}; },
      effect(fn) {
        const d = fn();
        if (typeof d === 'function') cleanups.push(d);
      },
    };

    // Normal ctx: route registers with auth: 'required' and rejects calls without an admitted peer
    applyHost(fakeCtx, {}, { storePath, coalesceMs: 40 });
    const route = routes.get('/api/local/dsh-discord');
    assert.ok(route);
    assert.equal(route.auth, 'required');
    const handler = route.handler;

    async function post(subPath, body, opts = { peer: fakePeer }) {
      const req = new EventEmitter();
      req.method = 'POST';
      req.url = `/api/local/dsh-discord${subPath}`;
      req[Symbol.asyncIterator] = async function* () {
        yield Buffer.from(JSON.stringify(body));
      };
      let status = 0;
      let raw = '';
      const res = {
        setHeader() {},
        writeHead(s) { status = s; },
        end(chunk) { raw = chunk || ''; },
      };
      await handler(req, res, opts.peer);
      return { status, json: raw ? JSON.parse(raw) : {} };
    }

    // H07: verify fail-closed when peer is undefined
    const unauth = await post('/groups/create', { name: 'unauth' }, { peer: undefined });
    assert.equal(unauth.status, 401);

    const followups = [];
    const injects = [];
    agentsMap.set('a1', {
      id: 'a1',
      session: { id: 'a1' },
      followup(m) { followups.push(m); },
      inject(m) { injects.push(m); },
      whenIdle: async () => Promise.reject(new Error('idle error should be contained')),
    });
    agentsMap.set('a2', {
      id: 'a2',
      session: { id: 'a2' },
      followup() {},
      inject() {},
    });

    const outsider = { id: 'outsider', session: { id: 'outsider' } };
    agentsMap.set('outsider', outsider);

    const created = await post('/groups/create', { name: 'g', memberIds: ['a1', 'a2'], wakeMode: 'hybrid', maxAutoChain: 2 });
    assert.equal(created.status, 200);
    const groupId = created.json.group.id;

    // Verify AgentToolRegistry per-agent visibility: members see 4 tools, outsider sees 0
    assert.ok(includedToolRegistry);
    assert.equal(includedToolRegistry.getAll().length, 4);
    assert.equal(includedToolRegistry.getAll(agentsMap.get('a1')).length, 4);
    assert.equal(includedToolRegistry.getAll(agentsMap.get('a2')).length, 4);
    assert.equal(includedToolRegistry.getAll(outsider).length, 0);
    assert.equal(includedToolRegistry.get('discord_send_message', outsider), undefined);

    // H05: User sends message (schedules wake for a1), then a2 posts non-mention message in 40ms window.
    // Passive sync MUST NOT preempt a1's wake!
    await post('/groups/send', { groupId, content: 'hello everyone' });
    const sendTool = includedToolRegistry.get('discord_send_message', agentsMap.get('a2'));
    assert.ok(sendTool);
    await sendTool.execute({ group_id: groupId, content: 'a2 comment without mention' }, { agent: { id: 'a2' } });

    await new Promise((r) => setTimeout(r, 140));
    assert.equal(followups.length, 1, 'a1 must receive wake (not preempted by passive sync)');
    assert.equal(injects.length, 0, 'passive sync must not preempt pending wake');

    // H04 & H08: When sessions.flush fails, error is contained (no unhandledRejection) and cursor does NOT advance!
    flushShouldFail = true;
    await post('/groups/send', { groupId, content: 'second user msg' });
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(followups.length, 2); // followup called, flush threw
    // Now restore flush and trigger again -> unread still contains "second user msg"
    flushShouldFail = false;
    await post('/groups/send', { groupId, content: 'third user msg' });
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(followups.length, 3);
    const lastText = followups[2].content[0].text;
    assert.ok(lastText.includes('second user msg'), 'unflushed message must be retried because cursor did not advance');
    assert.ok(lastText.includes('third user msg'));

    for (const fn of cleanups) fn();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('C-H01, C-M01, C-M02, C-M03, C-M05, C-M06, C-M09: Client filter, store revision/unread, and mention caret logic', async () => {
  // Load client parts in an isolated Function sandbox to test pure client helpers directly
  const parts = [
    'client/02-store.js',
    'client/04-dm-and-filter.js',
    'client/05-group-chat.js',
  ].map((f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')).join('\n');

  const harness = new Function(
    'React', 'ReactDOM', 'h', 'Component', 'Fragment',
    'useCallback', 'useEffect', 'useLayoutEffect', 'useMemo', 'useRef', 'useState', 'useSyncExternalStore',
    `${parts}
     return {
       computeDiscordHiddenMask,
       isNodeHidden,
       wrapGroupedView,
       filterTurnOutlineValue,
       computeGroupUnread,
       detectMentionAtCaret,
       createDiscordClientStore,
     };`
  );
  const api = harness({}, {}, () => null, class {}, Symbol(), () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, () => {});

  // C-H01 + C-M01: runtime-context inside Discord turn is neutral -> entire turn hidden (including synthetic anchor 4.1)
  // AND human message starting with "<dsh-discord-group-event" is NOT hidden!
  const fakeSession = {
    eventSource: {
      getSnapshot: () => ({
        entries: [
          { event: { type: 'turn/start', seq: 1, data: { turn: 1 } } },
          { event: { type: 'user/message', seq: 2, data: { source: { kind: 'dsh-discord' }, content: [{ type: 'text', text: '<dsh-discord-group-event>' }] } } },
          { event: { type: 'user/message', seq: 3, data: { source: { kind: 'runtime-context' }, content: [{ type: 'text', text: 'cwd=/tmp' }] } } },
          { event: { type: 'assistant/message', seq: 4, data: {} } },
          { event: { type: 'turn/end', seq: 5, data: { turn: 1 } } },
          { event: { type: 'turn/start', seq: 6, data: { turn: 2 } } },
          { event: { type: 'user/message', seq: 7, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '<dsh-discord-group-event example pasted by human' }] } } },
          { event: { type: 'user/message', seq: 8, data: { source: { kind: 'dsh-discord' }, content: [{ type: 'text', text: '<dsh-discord-group-sync>' }] } } },
          { event: { type: 'assistant/message', seq: 9, data: {} } },
          { event: { type: 'turn/end', seq: 10, data: { turn: 2 } } },
        ],
      }),
    },
  };

  const mask = api.computeDiscordHiddenMask(fakeSession);
  assert.ok(mask);
  assert.equal(api.isNodeHidden({ seq: 4 }, mask), true, 'Discord turn assistant must be hidden even with runtime-context');
  assert.equal(api.isNodeHidden({ anchorSeq: 4.1 }, mask), true, 'Synthetic anchor 4.1 inside Discord turn must be hidden');
  assert.equal(api.isNodeHidden({ seq: 7 }, mask), false, 'Human DM pasting <dsh-discord-group-event must NOT be hidden');
  assert.equal(api.isNodeHidden({ seq: 8 }, mask), true, 'Passive sync inside human turn must be hidden');
  assert.equal(api.isNodeHidden({ seq: 9 }, mask), false, 'Human turn assistant must remain visible');

  // C-M02: wrapGroupedView preserves prototype groupSource AND filters mixed group members
  class FakeGrouped {
    constructor(entries, sources) {
      this.entries = entries;
      this._sources = sources;
    }
    groupSource(k) { return this._sources[k]; }
  }
  const rawNodes = new Map([
    ['n7', { seq: 7 }],
    ['n8', { seq: 8 }],
    ['n4', { seq: 4 }],
  ]);
  const grouped = new FakeGrouped(
    [
      { kind: 'group', key: 'g-discord' },
      { kind: 'group', key: 'g-mixed' },
    ],
    {
      'g-discord': { getSnapshot: () => ({ members: [{ key: 'n4' }] }) },
      'g-mixed': { getSnapshot: () => ({ members: [{ key: 'n7' }, { key: 'n8' }] }) },
    }
  );
  const wrapped = api.wrapGroupedView(grouped, rawNodes, mask);
  assert.equal(typeof wrapped.groupSource, 'function', 'groupSource prototype method must be preserved');
  assert.equal(wrapped.entries.length, 1, 'pure Discord group removed');
  assert.equal(wrapped.entries[0].key, 'g-mixed');
  assert.deepEqual(wrapped.groupSource('g-mixed').getSnapshot().members, [{ key: 'n7' }], 'mixed group hidden sync member filtered');

  // C-M03: turnOutline filtering
  const outline = api.filterTurnOutlineValue({ turns: [{ turn: 1, seq: 1 }, { turn: 2, seq: 6 }] }, mask);
  assert.deepEqual(outline.turns.map((t) => t.turn), [2]);

  // C-M06: computeGroupUnread strictly based on userReadSeq
  assert.equal(
    api.computeGroupUnread(
      [
        { seq: 1, senderType: 'system' },
        { seq: 2, senderType: 'agent' },
        { seq: 3, senderType: 'agent' },
      ],
      2
    ),
    1
  );

  // C-M09: detectMentionAtCaret does NOT match when caret moves into "hello"
  assert.deepEqual(api.detectMentionAtCaret('@Al hello', 3), { start: 0, end: 3, query: 'Al' });
  assert.equal(api.detectMentionAtCaret('@Al hello', 7), null);
});

test('Create group focuses the name once and preserves editing across live updates', async () => {
  const document = { body: {} };
  const window = new EventTarget();
  const inputs = [];
  function h(type, props) {
    const el = { type, props, isConnected: true, focus() { document.activeElement = this; } };
    if (type === 'input') inputs.push(el);
    return el;
  }
  const opener = h('button');
  const close = h('button');
  const dialog = {
    querySelector(selector) {
      const attr = selector.match(/^\[([\w-]+)\]$/)?.[1];
      return attr ? inputs.find(el => Object.hasOwn(el.props, attr)) : close;
    },
  };

  // Replay the effects whose dependencies change when the overlay supplies a new onClose.
  const effects = [];
  let index;
  function useEffect(setup, deps) {
    const slot = index++;
    const prev = effects[slot];
    if (prev && deps.length === prev.deps.length && deps.every((dep, i) => dep === prev.deps[i])) return;
    prev?.cleanup();
    effects[slot] = { deps, cleanup: setup() };
  }
  const source = readFileSync(new URL('../client/06-modals.js', import.meta.url), 'utf8');
  const useState = (init) => [typeof init === 'function' ? init() : init];
  const createGroup = new Function(
    'document', 'window', 'h', 'useRef', 'useEffect', 'useState',
    source + '\nreturn CreateGroupModal;'
  )(document, window, h, () => ({ current: dialog }), useEffect, useState);
  const modal = createGroup({});
  const [name, description] = inputs;
  const render = (onClose) => {
    index = 0;
    modal.type({ ...modal.props, onClose });
  };
  opener.focus();
  const closed = [];
  render(() => closed.push('first'));
  assert.equal(document.activeElement, name);
  description.focus();
  render(() => closed.push('latest'));
  assert.equal(document.activeElement, description);

  const escape = (isComposing) => Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape', isComposing });
  assert.equal(window.dispatchEvent(escape(true)), true);
  assert.deepEqual(closed, []);
  window.dispatchEvent(escape(false));
  assert.deepEqual(closed, ['latest']);
  for (const effect of effects) effect.cleanup();
  document.activeElement = document.body;
  await Promise.resolve();
  assert.equal(document.activeElement, opener);
});

test('Explicit opt-in friends: addFriend, removeFriend, group cleanup, and migration from v1 state', async () => {
  const dir = makeTempDir();
  try {
    const p = join(dir, 'state.json');
    // Simulate legacy v1 state where many personas existed without explicit friends list
    writeFileSync(
      p,
      JSON.stringify({
        version: 1,
        revision: 2,
        personas: {
          s1: { sessionId: 's1', name: 'Nova' },
          s2: { sessionId: 's2', name: 'Atlas' },
        },
        groups: {
          g1: { id: 'g1', name: 'dev', memberIds: ['s1'], messages: [] },
        },
      }),
      'utf8'
    );
    const s = new DiscordStore(p);
    await s.load();
    // Only s1 (in group g1) is migrated as a friend; s2 is NOT auto-included
    assert.equal(s.isFriend('s1'), true);
    assert.equal(s.isFriend('s2'), false);

    // Explicitly add s3 with custom name
    const added = await s.addFriend('s3', { name: 'Kira', bio: 'QA engineer' });
    assert.equal(added.persona.name, 'Kira');
    assert.equal(s.isFriend('s3'), true);
    assert.ok(s.snapshot().friends.includes('s3'));

    // Removing s1 removes from friends and also cleanly removes from group g1
    const rem = await s.removeFriend('s1');
    assert.equal(rem.removed, true);
    assert.deepEqual(rem.affectedGroupIds, ['g1']);
    assert.equal(s.isFriend('s1'), false);
    assert.deepEqual(s.getGroup('g1').memberIds, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('useSyncExternalStore referential stability: repeated selector calls return identical references (no crash/eviction)', () => {
  const parts = [
    'client/02-store.js',
    'client/04-dm-and-filter.js',
  ].map((f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')).join('\n');

  const harness = new Function(
    'React', 'ReactDOM', 'h', 'Component', 'Fragment',
    'useCallback', 'useEffect', 'useLayoutEffect', 'useMemo', 'useRef', 'useState', 'useSyncExternalStore',
    `${parts}
     return { computeDiscordHiddenMask, createStableFilterAdapters };`
  );
  const api = harness({}, {}, () => null, class {}, Symbol(), () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, () => {});

  const fakeSession = {
    eventSource: {
      getSnapshot: () => ({
        entries: [
          { event: { type: 'turn/start', seq: 1, data: { turn: 1 } } },
          { event: { type: 'user/message', seq: 2, data: { source: { kind: 'dsh-discord' } } } },
          { event: { type: 'assistant/message', seq: 3, data: {} } },
          { event: { type: 'turn/end', seq: 4, data: { turn: 1 } } },
          { event: { type: 'turn/start', seq: 5, data: { turn: 2 } } },
          { event: { type: 'user/message', seq: 6, data: { source: { kind: 'user' } } } },
          { event: { type: 'assistant/message', seq: 7, data: {} } },
          { event: { type: 'turn/end', seq: 8, data: { turn: 2 } } },
        ],
      }),
    },
  };
  const mask = api.computeDiscordHiddenMask(fakeSession);
  const nodes = new Map([
    ['k2', { seq: 2 }],
    ['k3', { seq: 3 }],
    ['k6', { seq: 6 }],
    ['k7', { seq: 7 }],
  ]);
  const adapters = api.createStableFilterAdapters(mask, nodes);

  const chatSnap = {
    order: ['k2', 'k3', 'k6', 'k7'],
    nodes,
    navigation: { items: () => [{ anchorKey: 'k2' }, { anchorKey: 'k6' }] },
  };
  const c1 = adapters.deriveChatSnap(chatSnap);
  const c2 = adapters.deriveChatSnap(chatSnap);
  assert.strictEqual(c1, c2);
  assert.strictEqual(c1.order, c2.order);
  assert.strictEqual(c1.navigation.items(), c2.navigation.items());
  assert.deepEqual(c1.order, ['k6', 'k7']);

  class FakeGrouped {
    constructor(entries) { this.entries = entries; }
    groupSource() {
      return { getSnapshot: () => ({ members: [{ key: 'k6' }] }) };
    }
  }
  const convSnap = {
    views: { grouped: () => new FakeGrouped([{ kind: 'node', key: 'k2' }, { kind: 'node', key: 'k6' }]) },
  };
  const v1 = adapters.deriveConvSnap(convSnap);
  const v2 = adapters.deriveConvSnap(convSnap);
  assert.strictEqual(v1, v2);
  assert.strictEqual(v1.views.grouped('chat'), v2.views.grouped('chat'));
  assert.strictEqual(v1.views.grouped('chat').entries, v2.views.grouped('chat').entries);
  assert.deepEqual(v1.views.grouped('chat').entries, [{ kind: 'node', key: 'k6' }]);

  const outline = { turns: [{ turn: 1, seq: 1 }, { turn: 2, seq: 5 }] };
  assert.strictEqual(adapters.deriveOutline(outline), adapters.deriveOutline(outline));
});

test('v1.0.5: steer wake delivery, pure-turn concludeTurn guard, and CJK-adjacent @mention parsing', async () => {
  // 1. CJK-adjacent @mention parsing ("让@Nora说", "@all看看", "@User你好", while "@allow" must NOT match)
  const members = [
    { sessionId: 's-nora', name: 'Nora' },
    { sessionId: 's-v2', name: 'Vance-2' },
  ];
  const m1 = resolveMentions('让@Nora说一下，@Vance-2别插嘴，@all看看，@User你好，不要误匹配@allow或@Nora2', [], members);
  assert.deepEqual(
    m1.map((x) => `${x.type}:${x.sessionId || x.name}`),
    ['agent:s-nora', 'agent:s-v2', 'all:all', 'user:User']
  );

  // 2. Host wake uses agent.steer() when available, and discord_stay_silent only calls concludeTurn() on pure Discord turns
  const dir = makeTempDir();
  try {
    const storePath = join(dir, 'state.json');
    const handlers = new Map();
    let includedRegistry = null;
    const cleanups = [];
    const agentsMap = new Map();
    const fakePeer = { id: 'peer-2', principal: { kind: 'owner' } };

    const fakeCtx = {
      _services: {
        webServer: {
          register(route) { handlers.set(route.path, route.handler); return () => {}; },
        },
        tools: {
          include(registry) { includedRegistry = registry; return () => {}; },
        },
        agents: { get: (id) => agentsMap.get(id), list: () => [...agentsMap.values()] },
        sessions: { flush: async () => true },
        sessionController: { resolveAgent: async (id) => ({ agent: agentsMap.get(id) }) },
      },
      get(k) { return this._services[k]; },
      inject(keys, cb) {
        if (keys.every((k) => this._services[k])) {
          const d = cb({ get: (k) => this._services[k] });
          if (typeof d === 'function') cleanups.push(d);
        }
      },
      on() { return () => {}; },
      effect(fn) {
        const d = fn();
        if (typeof d === 'function') cleanups.push(d);
      },
    };

    applyHost(fakeCtx, {}, { storePath, coalesceMs: 30 });
    const handler = handlers.get('/api/local/dsh-discord');
    const steers = [];
    const followups = [];
    agentsMap.set('a1', {
      id: 'a1',
      session: { id: 'a1', snapshotEvents: () => [] },
      steer(m) { steers.push(m); },
      followup(m) { followups.push(m); },
      inject() {},
    });

    async function post(subPath, body) {
      const req = new EventEmitter();
      req.method = 'POST';
      req.url = `/api/local/dsh-discord${subPath}`;
      req[Symbol.asyncIterator] = async function* () { yield Buffer.from(JSON.stringify(body)); };
      let raw = '';
      await handler(req, { setHeader() {}, writeHead() {}, end(c) { raw = c || ''; } }, fakePeer);
      return JSON.parse(raw || '{}');
    }

    const created = await post('/groups/create', { name: 'steer-test', memberIds: ['a1'] });
    const groupId = created.group.id;
    await post('/groups/send', { groupId, content: 'hello @a1' });
    await new Promise((r) => setTimeout(r, 90));

    assert.equal(steers.length, 1, 'wake must prefer agent.steer() for real-time mid-work steering');
    assert.equal(followups.length, 0);

    const silentTool = includedRegistry.get('discord_stay_silent', agentsMap.get('a1'));
    assert.ok(silentTool);

    // Case A: pure Discord wake turn -> MUST call concludeTurn()
    let concludedPure = 0;
    const pureRes = await silentTool.execute(
      { group_id: groupId, reason: 'nothing to add' },
      {
        agent: {
          id: 'a1',
          session: {
            snapshotEvents: () => [
              { type: 'turn/start', seq: 1, data: { turn: 1 } },
              { type: 'user/message', seq: 2, data: { source: { kind: 'dsh-discord', mode: 'wake' } } },
              { type: 'user/message', seq: 3, data: { source: { kind: 'runtime-context' } } },
            ],
          },
        },
        concludeTurn() { concludedPure += 1; },
      }
    );
    assert.equal(pureRes.concluded_turn, true);
    assert.equal(concludedPure, 1);

    // Case B: mixed active work turn (human DM + steered Discord event) -> MUST NOT call concludeTurn()!
    let concludedMixed = 0;
    const mixedRes = await silentTool.execute(
      { group_id: groupId, reason: 'busy working' },
      {
        agent: {
          id: 'a1',
          session: {
            snapshotEvents: () => [
              { type: 'turn/start', seq: 10, data: { turn: 2 } },
              { type: 'user/message', seq: 11, data: { source: { kind: 'user' } } },
              { type: 'user/message', seq: 12, data: { source: { kind: 'dsh-discord', mode: 'wake' } } },
            ],
          },
        },
        concludeTurn() { concludedMixed += 1; },
      }
    );
    assert.equal(mixedRes.concluded_turn, false);
    assert.equal(concludedMixed, 0);

    for (const fn of cleanups) fn();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
