import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import vm from 'node:vm';

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8');
const id = 'new model/a+b?preview';
const probes = { enabled: true, cacheAvailable: true, queued: 2, running: 'other', recheckable: [id] };
const status = { configured: true, capabilityProbes: probes, models: [
  { id: 'other', api: 'test-api', capabilities: { supportsStrictMode: { value: true, source: 'pi' } } },
  { id, api: 'test-api', capabilities: {
    supportsMidConvoSystemMessages: { value: true, source: 'upstream' },
    supportsAdditionalTools: { value: false, source: 'probe', verifiedAt: Date.UTC(2026, 0, 3) },
    prefixCacheReuse: { value: null, source: 'unknown' },
  } },
] };

// Exercise the actual slot callbacks. Keep state between explicit renders;
// no network, browser, real profile, or sibling price-panel effects.
function panel(language = 'en') {
  let manifest, card, messages, cursor;
  const calls = [], state = [], replies = [];
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState(initial) {
      const index = cursor++;
      if (!(index in state)) state[index] = initial;
      return [state[index], value => { state[index] = value; }];
    },
    useRef(initial) { return this.useState({ current: initial })[0]; },
    useEffect() {}, useSyncExternalStore() {}, Fragment: Symbol(),
  };
  vm.runInNewContext(source, {
    window: { __ModuleLoader__: { load(value) { manifest = value; } } },
    AbortController, setTimeout, clearTimeout,
    async fetch(path, options) {
      calls.push({ path, ...options });
      const value = await replies.shift();
      if (!value) throw new Error('private transport details');
      return { ok: true, status: options.method === 'POST' ? 202 : 200, json: async () => ({ ok: true, value }) };
    },
  });
  manifest.factory(() => React).apply({
    remote: { settings: { describe() {}, mutate() {} } }, effect: cb => cb(),
    locale: { register(_name, copy) { messages = copy[language]; }, bind: () => key => messages[key], getSnapshot: () => ({ active: language }) },
    slots: { inject: (_name, cb) => cb(), register({ key }, component) { if (key) card = component; } },
  });
  const find = configured => {
    cursor = 0;
    const view = card({ configured, provider: { provider: 'github-copilot-live' } });
    state.length = 0;
    return view.children.find(child => child?.type?.name === 'CapabilityPanel')?.type;
  };
  assert.equal(find(false), undefined);
  const render = find(true);
  function view() {
    cursor = 0;
    const all = [];
    function visit(item) { if (item) { all.push(item); item.children?.forEach(visit); } }
    visit(render());
    return {
      text: all.filter(s => typeof s === 'string').join(' '),
      select: all.find(e => e.type === 'select')?.props,
      button: label => all.find(e => e.type === 'button' && e.children[0].includes(label))?.props,
    };
  }
  return { view, calls, replies };
}

test('only a configured card expands, loads progress on demand, and rechecks the selected model on click', async () => {
  const { calls, view, replies } = panel();
  assert.equal(view().button('Model capabilities')['aria-expanded'], false);
  assert.equal(calls.length, 0);
  replies.push(status);
  view().button('Model capabilities').onClick();
  await setImmediate();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/api/copilot-live/status');
  assert.equal(calls[0].method, 'GET');
  assert.match(view().text, /Checking other · 2 queued.*pi catalog/);
  assert.equal(view().button('Recheck'), undefined);
  view().select.onChange({ target: { value: id } });
  assert.match(view().text, /Supported Live catalog.*Unsupported Verified .*2026.*Unknown.*consume Copilot credits/);
  assert.equal(calls.length, 1);
  replies.push({ ...probes, running: id });
  const send = view().button('Recheck').onClick;
  send(); send();
  await setImmediate();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].path, '/api/copilot-live/recheck?model=' + encodeURIComponent(id));
  assert.equal(calls[1].method, 'POST');
  assert.equal(calls[1].headers['X-Copilot-Live-Recheck'], '1');
  assert.ok(calls.every(c => c.credentials === 'same-origin' && c.cache === 'no-store'));
  assert.match(view().text, /Recheck accepted/);
  assert.equal(view().button('Recheck').disabled, true);
  replies.push({ ...status, capabilityProbes: { enabled: false } });
  view().button('Refresh progress').onClick();
  await setImmediate();
  assert.deepEqual(calls.map(item => item.method), ['GET', 'POST', 'GET']);
  assert.match(view().text, /Automatic checks disabled/);
  assert.equal(view().button('Recheck'), undefined);
});

test('Chinese panel cancels stale reads on close and keeps transport errors private', async () => {
  const { calls, view, replies } = panel('zh');
  replies.push(status);
  view().button('模型能力').onClick();
  view().button('模型能力').onClick();
  assert.ok(calls[0].signal.aborted);
  view().button('模型能力').onClick();
  await setImmediate();
  assert.match(view().text, /未能确认结果/);
  assert.doesNotMatch(view().text, /private|other|重新验证此模型/);
  assert.deepEqual(calls.map(item => item.method), ['GET', 'GET']);
});
