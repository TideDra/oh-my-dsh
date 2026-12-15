// Build a portable offline index over the reviewed JSON file. The index
// contains no native binary, session data or captured model conversation.
import { readFileSync, writeFileSync } from 'node:fs'

const target = process.argv[2]
if (!target) throw new Error('Usage: node tools/agy1530/explorer.mjs OUTPUT.html')
const data = JSON.parse(readFileSync(new URL('../../docs/analysis/agy-1.5.30-source.json', import.meta.url)))
const source = JSON.stringify(data).replaceAll('<', '\\u003c')

function explorer() {
  const info = JSON.parse(document.getElementById('record').textContent)
  const byId = info.functions
  const groups = info.core_tool
  const get = id => document.getElementById(id)
  const node = (tag, label, cls) => {
    const item = document.createElement(tag)
    if (label != null) item.textContent = label
    if (cls) item.className = cls
    return item
  }
  const link = (key, title, cls) => {
    const a = node('a', title, cls)
    a.href = '#' + key
    return a
  }
  const row = (...list) => {
    const div = node('div', '', 'grid')
    div.append(...list)
    return div
  }
  const table = (labels, rows) => {
    const t = node('table')
    const tr = t.createTHead().insertRow()
    for (const field of labels) tr.append(node('th', field))
    const body = t.createTBody()
    for (const entry of rows) {
      const line = body.insertRow()
      for (const value of entry) {
        const cell = line.insertCell()
        if (value instanceof Node) cell.append(value)
        else cell.textContent = value
      }
    }
    return t
  }
  const tools = { ...groups.main, ...groups.conditional }
  const catalog = Object.entries(byId).sort((a, b) => a[1].name.localeCompare(b[1].name))
  const shortName = f => f.name.split('/').at(-1)
  const fn = id => link(id, shortName(byId[id]), 'mono')
  const meta = (label, text) => {
    const div = node('div')
    div.append(node('span', label, 'hint'), node('code', text))
    return div
  }
  const first = '100952'
  let selected = first
  const search = get('search')
  const list = get('list')
  const pane = get('detail')

  function filter() {
    const q = search.value.toLowerCase().trim()
    const filter = get('scope').value
    const rows = catalog.filter(([k, f]) => {
      const content = [k, f.name, f.source, f.pc].join(' ').toLowerCase()
      if (!content.includes(q)) return false
      if (filter === 'sites') return info.branch_sites.some(s => String(s[0]) === k)
      if (filter === 'patch') return f.name in info['1.5.31'].focus_instruction_counts
      return true
    })
    list.replaceChildren()
    for (const [k, f] of rows) {
      const item = link(k, '', 'entry')
      item.append(node('b', shortName(f)), node('small', f.source.split('/').at(-1) + '  ·  ' + k))
      if (k === selected) item.setAttribute('aria-current', 'true')
      list.append(item)
    }
    get('count').textContent = rows.length + ' 个函数'
    if (!rows.length) list.append(node('p', '没有匹配项。试试文件名、函数编号或入口地址。', 'muted'))
  }

  function tool(key) {
    const args = groups.argument_checks[key]
    pane.append(node('div', key in groups.main ? '主工具' : '条件工具', 'label'), node('h2', key, 'mono'))
    for (const t of tools[key]) {
      pane.append(node('h3', t.type), meta('Go 接口方法表地址', t.itab),
        table(['方法', '实际函数', '索引'], ['Name', 'Description', 'ParameterSchema', 'Execute']
          .map(name => [name, fn(t[name]), t[name]])))
    }
    if (!args) return
    pane.append(node('h3', '声明参数与类型'),
      node('p', '按 Go 反射标签与当前预设的字段名对照。运行时添加的必填标记由双端请求测试核对。', 'muted'),
      row(meta('参数结构体', args.type), meta('描述符地址', args.at)),
      table(['JSON 路径', 'Go 字段', '类型', '显式 required'], Object.entries(args.fields)
        .map(([name, [field, type]]) => [name, field, type, args.required.includes(name) ? '是' : '—'])))
    if (Object.keys(args.constraints).length) {
      pane.append(node('h3', '静态约束'), table(['字段规则', '值'], Object.entries(args.constraints)))
    }
  }

  function detail(key) {
    const f = byId[key]
    const incoming = [], outgoing = []
    for (const [from, to, pcs] of info.calls_from_to_sites) {
      if (String(from) === key) outgoing.push([fn(to), pcs.join(', ')])
      if (String(to) === key) incoming.push([fn(from), pcs.join(', ')])
    }
    const ops = info.branch_sites.filter(r => String(r[0]) === key)
    pane.append(node('div', '函数编号 ' + key, 'label'), node('h2', shortName(f), 'mono'),
      node('p', f.source, 'path'), row(meta('入口地址', f.pc), meta('末地址（不含）', f.end_exclusive),
        meta('解码指令数', f.instructions.toLocaleString('en-US'))))
    const versions = []
    for (const v of ['1.5.26', '1.5.31']) {
      const diff = info[v].focus_instruction_counts[f.name]
      const n = diff?.[v === '1.5.26' ? 0 : 1]
      const text = !diff ? '归一化指纹相同' : n == null ? '无同名记录' : '指纹有变化，' + n + ' 条指令'
      versions.push(node('span', v + '  ' + text, 'tag'))
    }
    const tags = node('div', '', 'tags')
    tags.append(...versions)
    pane.append(tags)
    if (ops.length) {
      pane.append(node('h3', '已核对的指令位置'), table(['程序计数器', '源位置', '指令'],
        ops.map(([, pc, line, op, arg]) => [pc, line, node('code', op + ' ' + arg)])))
    }
    if (key === '100952') {
      pane.append(node('h3', '结束原因跳转表'), table(['枚举值', '目标地址'],
        info.output_switch.targets_by_enum.map((pc, i) => [i, pc])))
    }
    for (const [title, list] of [['调用的函数', outgoing], ['调用此函数的位置', incoming]]) {
      if (list.length) pane.append(node('h3', title), table(['函数', '直接调用地址'], list))
    }
    if (key === '156526') {
      pane.append(node('h3', '内嵌 Python 接口'), table(['接口', '行号', '参数'],
        Object.entries(info.reference.prelude.api).map(([name, m]) => [name, m.lines.join('–'), m.args ?? '异常类型'])))
    }
    pane.append(node('h3', '复核信息'), meta('完整函数名（省略包根路径）', f.name),
      meta('机器码 SHA-256', f.byte_sha256),
      meta('从插件目录运行', 'python tools/agy1530/decode.py "$AGY_BIN" ' + key + ' --mode flow'))
  }

  function render() {
    selected = location.hash.slice(1)
    const isTool = Object.hasOwn(tools, selected)
    if (!isTool && !Object.hasOwn(byId, selected)) selected = first
    pane.replaceChildren()
    if (isTool) tool(selected)
    else detail(selected)
    for (const item of document.querySelectorAll('.strip a')) {
      if (item.hash === '#' + selected) item.setAttribute('aria-current', 'true')
      else item.removeAttribute('aria-current')
    }
    pane.append(node('p', '仅展示选取的函数与核验过的直接调用点。接口候选可能受模型、配置或宿主能力影响。指纹只用于定位差异。', 'foot'))
    filter()
    const active = list.querySelector('[aria-current]')
    if (active) list.scrollTop = active.offsetTop - 8
    pane.scrollTop = 0
    if (location.hash && window.innerWidth <= 780) pane.scrollIntoView({ block: 'start' })
    document.title = (isTool ? selected : shortName(byId[selected])) + ' · AGY 1.5.30'
  }

  for (const id of Object.keys(tools)) get('tools').append(link(id, id))
  for (const [id, title] of [['100906', '执行循环'], ['100952', '输出重试'], ['100900', '空回复'],
    ['100917', '工具调度'], ['107426', '生成摘要'], ['156526', '工作流'], ['151176', '切换模型']]) {
    get('important').append(link(id, title))
  }
  get('identity').textContent = info.reference.go + ' · ' + info.reference.sha256.slice(0, 16)
  get('metrics').textContent = info.checks.function_records + ' 个重点函数  /  ' +
    info.checks.direct_edges + ' 条调用关系  /  ' + info.checks.schema_properties + ' 个参数字段'
  search.addEventListener('input', filter)
  get('scope').addEventListener('change', filter)
  search.addEventListener('keydown', e => {
    if (e.key === 'Enter') list.querySelector('a')?.click()
  })
  window.addEventListener('hashchange', render)
  render()
}

const page = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<title>AGY 1.5.30 实现索引</title>
<style>
:root{--ink:#132a31;--sub:#52646b;--edge:#dce6e3;--teal:#006b56;--low:#e1f3eb;--mono:ui-monospace,'SFMono-Regular',Consolas,monospace}
*{box-sizing:border-box}body{margin:0;color:var(--ink);font:14px/1.6 system-ui,sans-serif;background:#f2f6f5}
header{background:#112e36;color:white;padding:24px 4vw 23px;display:flex;align-items:center;justify-content:space-between;gap:20px}
h1,h2,h3,p{margin:0}h1{font-size:23px;letter-spacing:.01em}h2{font-size:25px;overflow-wrap:anywhere;line-height:1.32}
h3{font-size:15px;margin:25px 0 10px}header small,#metrics{color:#afccc8}header small{font:12px var(--mono)}code,.mono,.path{font-family:var(--mono)}code,.path{overflow-wrap:anywhere;font-size:13px}
a{color:var(--teal);text-decoration:none}a:hover{text-decoration:underline}a:focus-visible,input:focus-visible,select:focus-visible{outline:3px solid #12b98b;outline-offset:2px}
main{max-width:1640px;padding:22px 4vw;margin:auto}.strip,.tags{display:flex;flex-wrap:wrap;gap:6px}.strip a,.tag{display:block;background:white;border:1px solid var(--edge);border-radius:6px;padding:4px 10px;font-size:13px}
.strip a:hover,[aria-current=true]{text-decoration:none}.strip a[aria-current],.strip a:hover{background:var(--teal);color:white}
#tools{margin:11px 0 20px}#tools a{font:12px var(--mono);padding:5px 9px}
.layout{display:grid;grid-template-columns:minmax(235px,25%) minmax(0,1fr);border:1px solid var(--edge);border-radius:12px;background:white;overflow:hidden}
aside{padding:16px 12px;background:#fafcfb;border-right:1px solid var(--edge);min-width:0}
input,select{font:inherit;font-size:13px;display:block;border:1px solid #ccdbd5;border-radius:6px;padding:8px 9px;background:white;color:var(--ink);width:100%;margin:0 0 9px}
#list{position:relative;overflow:auto;height:calc(100vh - 446px);min-height:340px}#count,.hint{font-size:12px;color:var(--sub);display:block;margin:4px 0 6px}
.entry{padding:8px;display:block;border-radius:5px;overflow-wrap:anywhere;border-bottom:1px solid #eaf0ed}
.entry b{font:12px/1.5 var(--mono);color:var(--ink)}.entry small{display:block;font-size:11px;color:var(--sub)}
.entry[aria-current],.entry:hover{background:var(--low);text-decoration:none}
#detail{padding:24px 30px;overflow:auto;max-height:calc(100vh - 255px);min-height:490px}
.label{font-size:12px;font-weight:600;color:var(--teal);margin-bottom:4px}.path{margin-top:6px;color:var(--sub)}
.grid{margin:20px 0 14px;display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));background:#f3f7f6;padding:12px 17px;gap:9px;border-radius:8px}
.grid div{min-width:0}.grid code{font-size:15px;font-weight:600}.grid .hint{margin:0 0 2px}
.tag{background:#f5f8f7;color:var(--sub);font-size:12px}
table{width:100%;border-collapse:collapse;text-align:left;overflow-wrap:anywhere;font-size:13px}th,td{border-bottom:1px solid #e5ecea;padding:8px 9px;vertical-align:top}th{background:#f7faf9;color:var(--sub);font-weight:500}
td{font-family:var(--mono)}td a{font-size:13px}.muted,.foot{color:var(--sub);font-size:13px}.foot{margin:23px 0 6px;padding-top:12px;border-top:1px solid var(--edge)}
@media(max-width:780px){header{display:block;padding:16px}#metrics{font-size:12px}main{padding:12px}.layout{display:block}#detail{max-height:none;min-height:0;padding:18px}#list{min-height:0;height:125px}h2{font-size:20px}td,th{padding:6px;font-size:12px}table{table-layout:fixed}aside{border-bottom:1px solid var(--edge);border-right:0}}
</style></head>
<body><header><div><h1>AGY 1.5.30 实现索引</h1><small id="identity"></small></div><div id="metrics"></div></header>
<main><nav aria-label="关键路径" class="strip" id="important"></nav>
<nav aria-label="工具与方法表" class="strip" id="tools"></nav>
<div class="layout"><aside><input id="search" placeholder="搜索函数、文件名、编号或地址" aria-label="搜索函数">
<select id="scope" aria-label="筛选"><option value="all">全部函数</option><option value="sites">有指令核验的位置</option><option value="patch">1.5.31 指纹发生变化</option></select>
<div id="count" aria-live="polite"></div><nav id="list" aria-label="函数列表"></nav></aside>
<section id="detail" aria-live="polite"></section></div></main>
<script id="record" type="application/json">${source}</script>
<script>(${explorer.toString()})();</script></body></html>`
writeFileSync(target, page)
