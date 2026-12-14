import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { utf8SafeHead } from './truncation.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const PACKAGE_BUILTIN_SKILLS_DIR = resolve(__dirname, '..', 'builtin', 'skills')

const DEFAULT_MOUNTED_BUILTIN_SKILL_DIRS = [
  'agy-customizations',
  'antigravity_guide',
  'conversations',
  'run-workflow',
  'native_swarm',
  'swarm_monitor',
  'swarm_pane',
]

const CUSTOMIZATION_DIR_NAMES = ['.agent', '.agents', '_agent', '_agents']
const RULE_FILENAMES = ['AGENTS.md', 'GEMINI.md']
const MAX_RULE_FILE_BYTES = 24_000
const DEFAULT_RULES_TOKEN_BUDGET = 20_000

/**
 * Resolve `<appDataDir>` (`~/.gemini/antigravity-cli` by default, or explicit config/env override).
 */
export function resolveAgyAppDataDir(explicitDir) {
  const candidate =
    explicitDir ||
    process.env.AGY_APP_DATA_DIR ||
    process.env.DSH_AGY_APP_DATA_DIR ||
    join(homedir(), '.gemini', 'antigravity-cli')
  return resolve(candidate)
}

function syncDirContentsIfChanged(srcDir, dstDir) {
  mkdirSync(dstDir, { recursive: true })
  for (const ent of readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = join(srcDir, ent.name)
    const dstPath = join(dstDir, ent.name)
    if (ent.isDirectory()) {
      syncDirContentsIfChanged(srcPath, dstPath)
      continue
    }
    if (!ent.isFile()) continue
    const srcBuf = readFileSync(srcPath)
    let needsCopy = true
    if (existsSync(dstPath)) {
      try {
        const dstBuf = readFileSync(dstPath)
        if (srcBuf.equals(dstBuf)) needsCopy = false
      } catch {}
    }
    if (needsCopy) {
      cpSync(srcPath, dstPath, { force: true })
    }
  }
}

/**
 * Ensure the default official builtin skills exist and stay fresh under `<appDataDir>/builtin/skills/`
 * (mirroring `agy 1.5.16`'s extraction so `read_file` on any listed builtin `SKILL.md` or its
 * `docs/`/`references/` works in clean containers and refreshes stale files from earlier versions).
 */
export function ensureBuiltinSkillsMaterialized(appDataDir) {
  const targetSkillsRoot = join(appDataDir, 'builtin', 'skills')
  try {
    mkdirSync(targetSkillsRoot, { recursive: true })
    if (existsSync(PACKAGE_BUILTIN_SKILLS_DIR)) {
      for (const dirName of DEFAULT_MOUNTED_BUILTIN_SKILL_DIRS) {
        const src = join(PACKAGE_BUILTIN_SKILLS_DIR, dirName)
        const dst = join(targetSkillsRoot, dirName)
        if (existsSync(src)) {
          syncDirContentsIfChanged(src, dst)
        }
      }
    }
  } catch {
    // Read-only home fallback: callers fall back to PACKAGE_BUILTIN_SKILLS_DIR paths directly.
  }
  return existsSync(join(targetSkillsRoot, 'run-workflow', 'SKILL.md'))
    ? targetSkillsRoot
    : PACKAGE_BUILTIN_SKILLS_DIR
}

/**
 * Parse YAML frontmatter (`name` and `description`, supporting single-line, quoted, and `>-` / `>`
 * folded or `|` block scalars) from a `SKILL.md` file.
 */
function parseFields(markdownText) {
  const match = String(markdownText || '').match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if (!match) return null
  const lines = match[1].split(/\r?\n/)
  const fields = {}
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/)
    if (!kv) {
      i++
      continue
    }
    const key = kv[1]
    const rawVal = kv[2].trim()
    if (rawVal === '>-' || rawVal === '>' || rawVal === '|-' || rawVal === '|') {
      const folded = rawVal.startsWith('>')
      const blockLines = []
      i++
      while (i < lines.length && (/^\s+/.test(lines[i]) || lines[i].trim() === '')) {
        blockLines.push(lines[i].trim())
        i++
      }
      if (folded) {
        const paragraphs = []
        let current = []
        for (const bl of blockLines) {
          if (bl === '') {
            if (current.length > 0) {
              paragraphs.push(current.join(' '))
              current = []
            }
          } else {
            current.push(bl)
          }
        }
        if (current.length > 0) paragraphs.push(current.join(' '))
        fields[key] = paragraphs.join('\n').trim()
      } else {
        fields[key] = blockLines.join('\n').trim()
      }
      continue
    }
    fields[key] = rawVal.replace(/^['"]|['"]$/g, '').trim()
    i++
  }

  return fields
}

export function parseSkillFrontmatter(markdownText, fallbackName = '') {
  const fields = parseFields(markdownText)
  if (!fields) return null
  const name = fields.name || fallbackName
  const description = (fields.description || '').replace(/\s*\r?\n\s*/g, ' ').trim()
  const rawDisable = String(
    fields['disable-model-invocation'] ?? fields.disable_model_invocation ?? '',
  )
    .trim()
    .toLowerCase()
  const disableModelInvocation = rawDisable === 'true' || rawDisable === 'yes' || rawDisable === '1'
  if (!name || !description) return null
  return { name, description, disableModelInvocation }
}

/**
 * Compute the ancestor chain from `cwd` up to the repository root (directory containing `.git`
 * or matching `workspaceRoot`), ordered from root-most to `cwd` or `cwd` to root.
 */
export function getWorkspaceAncestorChain(cwd, workspaceRoots = []) {
  const resolvedCwd = resolve(cwd)
  const stopSet = new Set(workspaceRoots.map((w) => resolve(w)))
  const chainCwdToRoot = []
  let current = resolvedCwd
  while (true) {
    chainCwdToRoot.push(current)
    if (existsSync(join(current, '.git')) || stopSet.has(current)) {
      break
    }
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return chainCwdToRoot
}

function safeRealpath(filePath) {
  try {
    return realpathSync(filePath)
  } catch {
    return resolve(filePath)
  }
}

function expandRuleIncludes(rawContent, baseDir, visited = new Set()) {
  return rawContent.replace(/@\[[^\]]*\]\(([^)]+)\)/g, (fullMatch, relOrAbsPath) => {
    const target = isAbsolute(relOrAbsPath)
      ? relOrAbsPath
      : resolve(baseDir, relOrAbsPath.replace(/^file:\/\//, ''))
    const real = safeRealpath(target)
    if (visited.has(real) || !existsSync(real)) return fullMatch
    try {
      const st = statSync(real)
      if (!st.isFile()) return fullMatch
      const nextVisited = new Set(visited)
      nextVisited.add(real)
      const subText = readFileSync(real, 'utf8')
      return expandRuleIncludes(subText, dirname(real), nextVisited)
    } catch {
      return fullMatch
    }
  })
}

function capRuleBytesOnLineBoundary(text, maxBytes = MAX_RULE_FILE_BYTES) {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  const lines = text.split('\n')
  const kept = []
  let used = 0
  for (const line of lines) {
    const lineBytes = Buffer.byteLength(line, 'utf8') + (kept.length > 0 ? 1 : 0)
    if (used + lineBytes > maxBytes) {
      if (kept.length === 0) {
        // Single huge line fallback: UTF-8 safe slice (never cuts multi-byte lead/continuation bytes)
        return utf8SafeHead(Buffer.from(line, 'utf8'), maxBytes).toString('utf8')
      }
      break
    }
    kept.push(line)
    used += lineBytes
  }
  return kept.join('\n')
}

/**
 * Discover workspace and global rules (`AGENTS.md`, `GEMINI.md`, `.antigravity`/`.agents/rules/*.md`)
 * matching `agy 1.5.9`:
 * - Walks ancestor chain between repository root and `cwd` (root-first, alphabetical per directory:
 *   `AGENTS.md` then `GEMINI.md`, then `<customDir>/rules/*.md`);
 * - Deduplicates by resolved `realpath`;
 * - Caps each rule file at `24,000` bytes on line boundaries;
 * - Applies the `20,000`-token (`~80,000` chars) aggregate rules budget, demoting over-budget
 *   rules to on-demand file path pointers.
 */
export function discoverAgyRules({
  cwd,
  workspaces = [],
  globalConfigDir = process.env.AGY_GLOBAL_CONFIG_DIR ?? join(homedir(), '.gemini', 'config'),
  tokenBudget = DEFAULT_RULES_TOKEN_BUDGET,
}) {
  const seenRealPaths = new Set()
  const candidates = []

  const addCandidate = (filePath) => {
    if (!existsSync(filePath)) return
    try {
      const st = statSync(filePath)
      if (!st.isFile() || st.size === 0) return
      const real = safeRealpath(filePath)
      if (seenRealPaths.has(real)) return
      seenRealPaths.add(real)
      candidates.push(resolve(filePath))
    } catch {
      // ignore unreadable files
    }
  }

  // 1. Global `~/.gemini/config` rules if present
  if (globalConfigDir && existsSync(globalConfigDir)) {
    for (const fname of RULE_FILENAMES) {
      addCandidate(join(globalConfigDir, fname))
    }
    const globalRulesDir = join(globalConfigDir, 'rules')
    if (existsSync(globalRulesDir)) {
      try {
        for (const ent of readdirSync(globalRulesDir).sort()) {
          if (ent.endsWith('.md')) addCandidate(join(globalRulesDir, ent))
        }
      } catch {}
    }
  }

  // 2. Hierarchical workspace rules from Repo Root down to CWD
  const chainRootToCwd = getWorkspaceAncestorChain(cwd, workspaces).reverse()
  for (const dir of chainRootToCwd) {
    for (const fname of RULE_FILENAMES) {
      addCandidate(join(dir, fname))
    }
    for (const customRoot of CUSTOMIZATION_DIR_NAMES) {
      const rootCandidate = join(dir, customRoot)
      const rulesDir = join(rootCandidate, 'rules')
      if (existsSync(rulesDir)) {
        try {
          for (const ent of readdirSync(rulesDir).sort()) {
            if (ent.endsWith('.md')) addCandidate(join(rulesDir, ent))
          }
        } catch {}
      }
    }
  }

  const loadedRules = []
  let usedTokens = 0
  for (const absPath of candidates) {
    try {
      const raw = readFileSync(absPath, 'utf8')
      if (raw.trim().length === 0) continue
      // Directory rules use activation frontmatter. Standalone AGENTS.md
      // and GEMINI.md keep their entire text, including any YAML preamble.
      let body = raw
      if (basename(dirname(absPath)) === 'rules' && !RULE_FILENAMES.includes(basename(absPath))) {
        const meta = parseFields(raw)
        if (meta?.trigger === 'model_decision') {
          loadedRules.push({ path: absPath, conditional: true, description: meta.description ?? '' })
          continue
        }
        if (meta?.trigger !== 'always_on') continue
        body = raw.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '')
      }
      const expanded = expandRuleIncludes(body, dirname(absPath), new Set([safeRealpath(absPath)]))
      const capped = capRuleBytesOnLineBoundary(expanded, MAX_RULE_FILE_BYTES)
      const estTokens = Math.ceil(Buffer.byteLength(capped, 'utf8') / 4)
      if (usedTokens + estTokens <= tokenBudget) {
        loadedRules.push({ path: absPath, content: capped })
        usedTokens += estTokens
      } else {
        loadedRules.push({
          path: absPath,
          content: `[Rule omitted due to rules token budget; read ${absPath} if relevant.]`,
        })
      }
    } catch {
      // ignore read races
    }
  }

  return loadedRules
}

function recordDiscoveredSkill(parsed, skillMdPath, sinkMap, claimedNames) {
  if (!parsed || claimedNames.has(parsed.name)) return
  claimedNames.add(parsed.name)
  if (parsed.disableModelInvocation) return
  sinkMap.set(parsed.name, {
    name: parsed.name,
    path: skillMdPath,
    description: parsed.description,
  })
}

function scanSkillsFolder(skillsDir, sinkMap, claimedNames) {
  if (!skillsDir || !existsSync(skillsDir)) return
  try {
    for (const ent of readdirSync(skillsDir, { withFileTypes: true })) {
      if (!ent.isDirectory() && !ent.isSymbolicLink()) continue
      const skillMdPath = resolve(skillsDir, ent.name, 'SKILL.md')
      if (!existsSync(skillMdPath)) continue
      try {
        const text = readFileSync(skillMdPath, 'utf8')
        const parsed = parseSkillFrontmatter(text, ent.name)
        recordDiscoveredSkill(parsed, skillMdPath, sinkMap, claimedNames)
      } catch {}
    }
  } catch {}
}

function contained(path, root) {
  const rel = relative(safeRealpath(root), safeRealpath(path))
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
}

function chooseVersion(entries) {
  const stable = entries.find(e => e === 'stable')
  if (stable) return stable
  return entries.filter(e => /^v?\d+(?:\.\d+){0,2}$/.test(e))
    .sort((a, b) => b.replace(/^v/, '').localeCompare(a.replace(/^v/, ''), 'en', { numeric: true }))[0]
}

function loadDeclaredSkillsJson(jsonPath, sink, claimed, { home, root, workspace }, visited = new Set(), accepts = () => true) {
  const real = safeRealpath(jsonPath)
  if (visited.has(real) || !existsSync(real) || (root && !contained(real, root))) return
  const nextVisited = new Set(visited).add(real)
  const resolveEntry = raw => {
    if (raw === '~') return home
    if (raw.startsWith('~/')) return resolve(home, raw.slice(2))
    const local = resolve(workspace ?? dirname(jsonPath), raw)
    return root && !existsSync(local) ? resolve(root, raw) : local
  }
  let cfg
  try { cfg = JSON.parse(readFileSync(real, 'utf8')) } catch { return }
  const list = value => Array.isArray(value) ? value : []
  for (const kind of ['entries', 'inherits']) {
    for (const entry of list(cfg?.[kind])) {
      const raw = typeof entry === 'string' ? entry : entry?.path
      if (typeof raw !== 'string' || !raw) continue
      const path = resolveEntry(raw)
      if (!existsSync(path) || (root && !contained(path, root))) continue
      const includes = list(entry.include_only)
      const excludes = list(entry.exclude)
      const matches = (dir, item, include) => {
        if (typeof item !== 'string') return false
        if (!item.includes('/')) return basename(dir) === item
        return include && kind === 'entries'
          ? relative(path, dir).split(sep).join('/') === item
          : dir.split(sep).join('/').endsWith(item)
      }
      const allowed = dir => accepts(dir) && !excludes.some(x => matches(dir, x, false)) &&
        (!includes.length || includes.some(x => matches(dir, x, true)))
      if (kind === 'inherits') {
        loadDeclaredSkillsJson(path, sink, claimed, { home, root }, nextVisited, allowed)
        continue
      }
      try {
        const direct = basename(path) === 'SKILL.md' ? dirname(path) : path
        let dirs = [direct]
        if (!existsSync(join(direct, 'SKILL.md'))) {
          const children = readdirSync(direct, { withFileTypes: true })
            .filter(e => e.isDirectory() || e.isSymbolicLink()).map(e => e.name)
          const version = chooseVersion(children)
          dirs = (version ? [version] : children).map(name => join(direct, name))
        }
        for (const dir of dirs) {
          const file = join(dir, 'SKILL.md')
          if (!allowed(dir) || !existsSync(file) || (root && !contained(file, root))) continue
          if (!statSync(file).isFile()) continue
          recordDiscoveredSkill(parseSkillFrontmatter(readFileSync(file, 'utf8'), basename(dir)), file, sink, claimed)
        }
      } catch { /* Ignore unavailable customization packages. */ }
    }
  }
}

/**
 * Discover Skills in `agy 1.5.16`'s exact precedence order (highest priority wins on name collision,
 * skipping any skill with `disable-model-invocation: true`, final list sorted alphabetically):
 * 1. Workspace hierarchical discovery (`CWD -> Repo Root`: `.agent/skills`, `.agents/skills`, etc.)
 * 2. Workspace declared `skills.json`
 * 3. Global `~/.gemini/skills/`
 * 4. Global `~/.gemini/config/skills/`
 * 5. Global `~/.agents/skills/` (cross-tool Agent Skills standard added in `agy 1.5.16`)
 * 6. Builtin mounted skills (`agy-customizations`, `antigravity-guide`, `run-workflow`, `swarm_monitor`, `swarm_pane`;
 *    `native_swarm` has `disable-model-invocation: true` and is omitted from the model-facing catalog)
 * 7. Global `~/.gemini/config/skills.json`
 */
export function discoverAgySkills({
  cwd,
  workspaces = [],
  appDataDir,
  globalConfigDir,
  globalGeminiSkillsDir,
  globalAgentsSkillsDir,
  includeBuiltinSkills = true,
}) {
  const disableDefaultGlobals = globalConfigDir === '' || globalConfigDir === null
  const resolvedHome = process.env.AGY_HOME_DIR ?? homedir()
  const effGlobalConfigDir =
    globalConfigDir !== undefined
      ? globalConfigDir
      : process.env.AGY_GLOBAL_CONFIG_DIR ?? join(resolvedHome, '.gemini', 'config')
  const effGlobalGeminiSkillsDir =
    globalGeminiSkillsDir !== undefined
      ? globalGeminiSkillsDir
      : disableDefaultGlobals
        ? ''
        : process.env.AGY_GLOBAL_GEMINI_SKILLS_DIR ?? join(resolvedHome, '.gemini', 'skills')
  const effGlobalAgentsSkillsDir =
    globalAgentsSkillsDir !== undefined
      ? globalAgentsSkillsDir
      : disableDefaultGlobals
        ? ''
        : process.env.AGY_GLOBAL_AGENTS_SKILLS_DIR ?? join(resolvedHome, '.agents', 'skills')

  const byName = new Map()
  const claimedNames = new Set()
  const chainCwdToRoot = getWorkspaceAncestorChain(cwd, workspaces)

  // 1. Workspace discovery (CWD -> Repo Root)
  for (const dir of chainCwdToRoot) {
    for (const customRoot of CUSTOMIZATION_DIR_NAMES) {
      scanSkillsFolder(join(dir, customRoot, 'skills'), byName, claimedNames)
    }
  }

  // 2. Workspace declared skills.json
  for (const dir of chainCwdToRoot) {
    for (const customRoot of CUSTOMIZATION_DIR_NAMES) {
      loadDeclaredSkillsJson(join(dir, customRoot, 'skills.json'), byName, claimedNames, {
        home: resolvedHome, root: chainCwdToRoot.at(-1), workspace: dir,
      })
    }
  }

  // 3. Global `~/.gemini/skills` (highest user-global precedence in `agy 1.5.16`)
  if (effGlobalGeminiSkillsDir) {
    scanSkillsFolder(effGlobalGeminiSkillsDir, byName, claimedNames)
  }

  // 4. Global `~/.gemini/config/skills`
  if (effGlobalConfigDir) {
    scanSkillsFolder(join(effGlobalConfigDir, 'skills'), byName, claimedNames)
  }

  // 5. Global `~/.agents/skills` (cross-tool Agent Skills added in `agy 1.5.16`)
  if (effGlobalAgentsSkillsDir) {
    scanSkillsFolder(effGlobalAgentsSkillsDir, byName, claimedNames)
  }

  // 6. Default mounted Builtin skills (`native_swarm` filtered via `disable-model-invocation: true`)
  if (includeBuiltinSkills) {
    const builtinRoot = ensureBuiltinSkillsMaterialized(appDataDir)
    for (const dirName of DEFAULT_MOUNTED_BUILTIN_SKILL_DIRS) {
      const skillMdPath = resolve(builtinRoot, dirName, 'SKILL.md')
      if (!existsSync(skillMdPath)) continue
      try {
        const parsed = parseSkillFrontmatter(readFileSync(skillMdPath, 'utf8'), dirName)
        recordDiscoveredSkill(parsed, skillMdPath, byName, claimedNames)
      } catch {}
    }
  }

  // 7. Global declared `~/.gemini/config/skills.json`
  if (effGlobalConfigDir) {
    loadDeclaredSkillsJson(join(effGlobalConfigDir, 'skills.json'), byName, claimedNames, { home: resolvedHome })
  }

  return [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}
