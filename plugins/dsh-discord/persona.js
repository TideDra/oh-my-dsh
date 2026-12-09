import { createHash } from 'node:crypto';

export const PERSONA_NAMES = [
  'Nova', 'Atlas', 'Milo', 'Kira', 'Orion', 'Luna', 'Zephyr', 'Sora',
  'Vex', 'Iris', 'Cyrus', 'Nyx', 'Echo', 'Rowan', 'Kai', 'Lyra',
  'Axel', 'Freya', 'Theo', 'Aria', 'Juno', 'Zane', 'Cleo', 'Dante',
  'Mina', 'Felix', 'Vera', 'Leo', 'Sage', 'Quinn', 'Hazel', 'Riven',
  'Nora', 'Ezra', 'Tessa', 'Bram', 'Sylvie', 'Otis', 'Wren', 'Cora',
  'Skye', 'Gideon', 'Piper', 'Remy', 'Nadia', 'Caleb', 'Ivy', 'Marek',
  'Talia', 'Finn', 'Kael', 'Clara', 'Jett', 'Anya', 'Ronan', 'Elara',
  'Soren', 'Maya', 'Vance', 'Lina', 'Dax', 'Zara', 'Hugo', 'Mira',
];

export const AVATAR_COLORS = [
  '#5865F2', // Blurple
  '#57F287', // Green
  '#FEE75C', // Yellow
  '#EB459E', // Fuchsia
  '#ED4245', // Red
  '#3BA55D', // Emerald
  '#FAA61A', // Amber
  '#00AFF4', // Cyan
  '#9B59B6', // Amethyst
  '#E67E22', // Tangerine
  '#1ABC9C', // Teal
  '#E91E63', // Rose
  '#3498DB', // Sky
  '#F1C40F', // Gold
  '#FF6B6B', // Coral
  '#7289DA', // Periwinkle
];

export const AVATAR_STYLES = [
  'bot',
  'cat',
  'fox',
  'owl',
  'orbit',
  'gem',
];

export const ALL_MENTION_ALIASES = new Set(['all', 'everyone', 'here', '所有人', '全体']);
export const USER_MENTION_ALIASES = new Set(['user', 'human', '用户', '老板', '主人', 'you']);
export const RESERVED_HANDLES = new Set([
  ...ALL_MENTION_ALIASES,
  ...USER_MENTION_ALIASES,
  'system',
  '系统',
]);

function hashBytes(input) {
  return createHash('sha256').update(String(input)).digest();
}

export function normalizeHandle(name) {
  return String(name || '')
    .trim()
    .replace(/^@+/, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export function isReservedHandle(name) {
  return RESERVED_HANDLES.has(normalizeHandle(name));
}

export function generatePersona(sessionId, existingNames = new Set(), salt = '') {
  const digest = hashBytes(`${sessionId}:${salt}`);
  const baseIdx = digest.readUInt32BE(0) % PERSONA_NAMES.length;
  const colorIdx = digest.readUInt32BE(4) % AVATAR_COLORS.length;
  const styleIdx = digest.readUInt32BE(8) % AVATAR_STYLES.length;
  const avatarSeed = digest.subarray(12, 20).toString('hex');

  const taken = new Set(Array.from(existingNames, (n) => normalizeHandle(n)));

  let chosenName = PERSONA_NAMES[baseIdx];
  if (taken.has(normalizeHandle(chosenName)) || isReservedHandle(chosenName)) {
    let found = null;
    for (let offset = 1; offset < PERSONA_NAMES.length; offset++) {
      const candidate = PERSONA_NAMES[(baseIdx + offset) % PERSONA_NAMES.length];
      if (!taken.has(normalizeHandle(candidate)) && !isReservedHandle(candidate)) {
        found = candidate;
        break;
      }
    }
    if (found) {
      chosenName = found;
    } else {
      let suffix = 2;
      while (taken.has(normalizeHandle(`${chosenName}-${suffix}`))) {
        suffix += 1;
      }
      chosenName = `${chosenName}-${suffix}`;
    }
  }

  const now = Date.now();
  return {
    sessionId,
    name: chosenName,
    avatarSeed,
    avatarColor: AVATAR_COLORS[colorIdx],
    avatarStyle: AVATAR_STYLES[styleIdx],
    bio: '',
    createdAt: now,
    updatedAt: now,
  };
}

function isWordBoundaryBefore(ch) {
  if (!ch) return true;
  return !/[a-zA-Z0-9._-]/.test(ch);
}

function isWordBoundaryAfterForHandle(handle, ch) {
  if (!ch) return true;
  if (/[\s,.;:!?()[\]{}<>"'`~，。、；：！？（）【】《》「」\n\r\t]/.test(ch)) return true;
  // ASCII-ending handles (e.g. @Nora, @Vance-2, @all, @User) followed directly by
  // CJK text (e.g. "让@Nora说", "@all看看") are valid boundaries without false-matching
  // longer ASCII words like "@allow" or "@Nora2".
  if (/[a-zA-Z0-9]$/.test(handle) && !/[a-zA-Z0-9._-]/.test(ch)) return true;
  return false;
}

/**
 * Parse @mentions from message content plus explicit mention tokens against a
 * group's member personas.
 *
 * Uses a single left-to-right longest-match scanner so:
 * - Multi-word names like "@Alice Smith" consume their full span and do NOT
 *   double-match a shorter prefix member "@Alice" (fixes M05).
 * - Trailing punctuation like "@all." or "@User:" is properly respected as a
 *   boundary instead of being swallowed into the token (fixes M05).
 * - Duplicate handles resolve deterministically (and M04 prevents duplicate
 *   handles on rename).
 */
export function resolveMentions(content, explicitMentions, memberPersonas) {
  const results = [];
  const seenKeys = new Set();

  const addRef = (ref) => {
    const key = ref.type === 'agent' ? `agent:${ref.sessionId}` : ref.type;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    results.push(ref);
  };

  const validPersonas = (Array.isArray(memberPersonas) ? memberPersonas : []).filter(
    (p) => p && typeof p.sessionId === 'string' && p.sessionId && typeof p.name === 'string' && p.name.trim()
  );

  const bySessionId = new Map();
  const byHandle = new Map(); // normalizedHandle -> Persona[]
  for (const p of validPersonas) {
    bySessionId.set(p.sessionId, p);
    const h = normalizeHandle(p.name);
    if (!h) continue;
    let bucket = byHandle.get(h);
    if (!bucket) {
      bucket = [];
      byHandle.set(h, bucket);
    }
    bucket.push(p);
  }

  const matchToken = (rawToken) => {
    const rawStr = String(rawToken || '').trim();
    if (!rawStr) return;
    if (bySessionId.has(rawStr)) {
      const p = bySessionId.get(rawStr);
      addRef({ type: 'agent', sessionId: p.sessionId, name: p.name });
      return;
    }
    const clean = normalizeHandle(rawStr);
    if (!clean) return;
    if (ALL_MENTION_ALIASES.has(clean)) {
      addRef({ type: 'all', name: 'all' });
      return;
    }
    if (USER_MENTION_ALIASES.has(clean)) {
      addRef({ type: 'user', name: 'User' });
      return;
    }
    const matched = byHandle.get(clean);
    if (matched && matched.length > 0) {
      for (const p of matched) {
        addRef({ type: 'agent', sessionId: p.sessionId, name: p.name });
      }
    }
  };

  // 1. Explicit mention list (prefer sessionId when provided)
  if (Array.isArray(explicitMentions)) {
    for (const item of explicitMentions) {
      if (typeof item === 'string') {
        matchToken(item);
      } else if (item && typeof item === 'object') {
        if (item.type === 'all') addRef({ type: 'all', name: 'all' });
        else if (item.type === 'user') addRef({ type: 'user', name: 'User' });
        else if (typeof item.sessionId === 'string' && bySessionId.has(item.sessionId)) {
          const p = bySessionId.get(item.sessionId);
          addRef({ type: 'agent', sessionId: p.sessionId, name: p.name });
        } else if (typeof item.name === 'string') {
          matchToken(item.name);
        }
      }
    }
  }

  // 2. Single-pass left-to-right longest-match scanner over text
  const text = String(content || '');
  if (!text.includes('@')) return results;

  // Build candidate dictionary sorted strictly longest-first
  const candidates = [];
  for (const [handle, list] of byHandle.entries()) {
    candidates.push({ handle, kind: 'agent', personas: list });
  }
  for (const alias of ALL_MENTION_ALIASES) {
    candidates.push({ handle: alias, kind: 'all' });
  }
  for (const alias of USER_MENTION_ALIASES) {
    candidates.push({ handle: alias, kind: 'user' });
  }
  candidates.sort((a, b) => b.handle.length - a.handle.length);

  const lowerText = text.toLowerCase();
  let i = 0;
  while (i < text.length) {
    const at = text.indexOf('@', i);
    if (at === -1) break;
    const before = at === 0 ? '' : text[at - 1];
    if (!isWordBoundaryBefore(before)) {
      i = at + 1;
      continue;
    }
    const restLower = lowerText.slice(at + 1);
    let matchedLen = 0;
    for (const cand of candidates) {
      if (restLower.startsWith(cand.handle)) {
        const after = text[at + 1 + cand.handle.length] || '';
        if (isWordBoundaryAfterForHandle(cand.handle, after)) {
          if (cand.kind === 'all') {
            addRef({ type: 'all', name: 'all' });
          } else if (cand.kind === 'user') {
            addRef({ type: 'user', name: 'User' });
          } else {
            for (const p of cand.personas) {
              addRef({ type: 'agent', sessionId: p.sessionId, name: p.name });
            }
          }
          matchedLen = cand.handle.length;
          break;
        }
      }
    }
    i = matchedLen > 0 ? at + 1 + matchedLen : at + 1;
  }

  return results;
}
