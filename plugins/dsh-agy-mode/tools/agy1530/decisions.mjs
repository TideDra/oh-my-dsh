// Build a single-file local viewer. The packet contains branch metadata
// and generated test inputs only. No installed sources or captures.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { classifyAgyProviderFinish, resolveAgyRejectedOutput } from '../../src/envelopes.js'

const path = process.argv[2]
if (!path) throw new Error('node tools/agy1530/decisions.mjs OUTPUT.html')
const read = name => JSON.parse(readFileSync(new URL(`../../docs/analysis/agy-1.5.30-${name}.json`, import.meta.url)))
const logic = read('logic')
const host = read('host')
assert.equal(logic.sha256, host.agy)

const samples = []
for (const [finishReason, [protocol, core]] of Object.entries(logic.gemini_to_proto_and_core)) {
  const reason = classifyAgyProviderFinish({ finishReason })
  const decisions = logic.output.used_0_through_5[core].map((native, used) => {
    const result = reason && resolveAgyRejectedOutput(reason, used)
    const agyMode = !result ? 'accept' : result.exhausted ? 'exhausted' :
      result.text ? 'retry-feedback-' + result.source.retriesRemaining : 'retry-silent'
    assert.equal(agyMode, native, 'native decision changed at ' + finishReason)
    return { native, agyMode, feedback: result?.text ?? result?.exhausted }
  })
  samples.push({ finishReason, protocol, core, decisions })
}

function render() {
  const { logic, host, samples } = JSON.parse(document.querySelector('#data').textContent)
  const $ = id => document.getElementById(id)
  const element = (name, text, className) => {
    const el = document.createElement(name)
    if (text != null) el.textContent = text
    if (className) el.className = className
    return el
  }
  const raw = $('raw')
  const used = $('used')
  for (const [i, entry] of samples.entries()) {
    raw.add(new Option(entry.finishReason || '空字符串', String(i)))
  }
  raw.value = String(samples.findIndex(s => s.finishReason === 'MAX_TOKENS'))
  const label = code => ({
    accept: '接受候选',
    exhausted: '返回终止错误',
    'retry-silent': '原请求重试',
  })[code] ?? '带反馈重试，余 ' + code.at(-1) + ' 次'
  function decide() {
    const sample = samples[Number(raw.value)]
    const chosen = sample.decisions[Number(used.value)]
    $('proto').textContent = sample.protocol
    $('core').textContent = sample.core
    $('count').textContent = used.value
    $('direct').textContent = label(chosen.native)
    $('projected').textContent = label(chosen.agyMode)
    $('feedback').textContent = chosen.feedback || (chosen.native === 'accept'
      ? '进入正常工具派发或调用后检查。空回复另行处理。' : '不追加消息。上次被拒绝的候选不会出现在下一次模型请求。')
  }
  raw.onchange = used.oninput = decide
  decide()
  const groups = $('groups')
  const total = host.rows.length
  function addRow(parent, major, sub, right) {
    const line = element('div', null, 'row')
    const left = element('div')
    left.append(element('div', major, 'mono'), element('small', sub))
    line.append(left, element('span', right, 'meta'))
    parent.append(line)
    return line
  }
  function choose(index) {
    const row = host.rows[index]
    for (const [i, button] of [...groups.children].entries()) {
      button.setAttribute('aria-pressed', String(i === index))
    }
    $('topic').textContent = row.label
    $('topic-no').textContent = (index + 1).toString().padStart(2, '0') + ' / ' + total
    const dom = $('native')
    dom.replaceChildren()
    for (const go of row.go) {
      const fn = logic.functions[go.id]
      const box = element('details')
      const summary = element('summary')
      addRow(summary, fn.name.split('/').at(-1), fn.source + '  ·  ' + fn.entry,
        fn.experiments ? fn.experiments + ' 次分支实验' : '静态索引')
      box.append(summary)
      const body = element('div', null, 'body')
      body.append(element('small', '函数编号 ' + go.id + '，' + fn.blocks + ' 个基本块，' +
        fn.indirect_calls + ' 处间接调用。' + (fn.experiments ? '以下为模拟入口与停止地址。' : '本函数没有运行片段模拟。')))
      for (const [entry, end, n] of fn.entry_exit_counts ?? []) {
        body.append(element('div', entry + '  →  ' + end + '    × ' + n, 'mono'))
      }
      box.append(body)
      dom.append(box)
    }
    for (const scope of ['host', 'plugin']) {
      $(scope).replaceChildren()
      for (const node of row[scope]) {
        const source = host.sources[node.source]
        const line = addRow($(scope), node.enclosing + ' · L' + node.line, source.file,
          'L' + node.span[0] + '–' + node.span[1])
        line.title = node.node + '  SHA-256 ' + node.node_sha256
      }
    }
    $('tests').replaceChildren(...row.verification.map(t => element('code', t)))
  }
  for (const [i, r] of host.rows.entries()) {
    const button = element('button')
    button.append(element('small', String(i + 1).padStart(2, '0')), element('span', r.label))
    button.onclick = () => {
      choose(i)
      if (window.innerWidth < 820) $('detail').scrollIntoView()
    }
    groups.append(button)
  }
  choose(2)
  $('identity').textContent = '原生 ELF SHA-256 ' + host.agy
  $('total').textContent = total + ' 组判断'
  $('build').textContent = 'DSH ' + host.dsh
}

const packet = JSON.stringify({ logic, host, samples }).replaceAll('<', '\\u003c')
writeFileSync(path, `<!doctype html><html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<title>AGY 1.5.30 与 DSH 逻辑核对</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f3f5f2;color:#172c2b;font:15px/1.5 system-ui,"Noto Sans CJK SC",sans-serif}
main{max-width:1240px;margin:auto;padding:28px 32px 48px}header,.flex{display:flex;align-items:center;justify-content:space-between;gap:15px;flex-wrap:wrap}
header{margin-bottom:24px}h1,h2,h3,p{margin:0}h1{font-size:clamp(24px,3vw,34px);font-weight:680;letter-spacing:-.035em}h2{font-size:21px}
header p,.body,small,.meta,footer{color:#536d66}header p{margin-top:5px;font-size:14px}
.mono,code,pre,.meta,.eyebrow{font:13px/1.55 ui-monospace,Consolas,monospace;overflow-wrap:anywhere}
.eyebrow{color:#146456;letter-spacing:.07em}section,aside,article{background:white;border:1px solid #d8e1dc;border-radius:14px;min-width:0}
section{background:#122f2d;padding:22px 26px;color:#f6faf6}section small{color:#b5cebf}section h2{font-size:17px}
.inputs,.stages{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:22px;margin:16px 0}label{display:flex;align-items:center;gap:14px;min-width:0}
input,select{min-width:0;flex:1;accent-color:#98e2bf}select{background:#254742;color:white;border:1px solid #60867d;font:14px ui-monospace,monospace;padding:9px;border-radius:6px}
.stages{grid-template-columns:1fr 1fr 1.6fr 1.6fr;gap:1px;border-radius:8px;overflow:hidden;background:#42605b}
.stages div{background:#1a3c38;padding:12px 16px}.stages strong{display:block;font-size:18px;font-weight:550;color:#a5f3d3;margin-top:2px}
pre{padding:12px 16px;margin:0;background:#0e2625;color:#eef8ed;border-radius:7px;min-height:83px;white-space:pre-wrap;font-size:12.5px}
.layout{display:grid;grid-template-columns:295px minmax(0,1fr);gap:20px;margin:22px 0}aside{padding:10px;align-self:start}
aside .flex{padding:8px 11px 14px}button{width:100%;border:0;border-radius:7px;background:none;color:inherit;display:flex;align-items:center;gap:12px;padding:9px 12px;text-align:left;cursor:pointer;font:inherit;font-size:14px}
button:hover{background:#eff5f1}button[aria-pressed=true]{background:#d6ede3;color:#0a5148;font-weight:650}
article{padding:22px 25px}h3{margin-top:18px;font-size:14px;font-weight:650;color:#236457;border-bottom:1px solid #d3e4dc;padding:0 0 8px}
.row{display:flex;align-items:center;justify-content:space-between;gap:13px;padding:9px 0;border-bottom:1px solid #edf0ed;overflow-wrap:anywhere}
.row .mono{font-size:14px}.row small{font-size:12px}.meta{white-space:nowrap;font-size:12px}
summary{cursor:pointer;list-style:none}summary .row:before{content:"+";font:19px ui-monospace;color:#317364}summary .row>div{flex:1}
details[open] summary .row:before{content:"−"}.body{padding:12px;background:#f5f7f5;border-radius:6px}
.body .mono{margin-top:6px}code{display:inline-block;background:#edf3ee;padding:4px 8px;border-radius:5px;margin:9px 6px 0 0}
footer{font-size:13px}footer .mono{font-size:11px;margin-top:8px}
@media(max-width:820px){main{padding:16px 12px}.layout,.inputs{grid-template-columns:minmax(0,1fr);gap:12px}section,article{padding:16px}
.stages{grid-template-columns:1fr 1fr}.stages div{padding:9px}.stages strong{font-size:15px}summary .row,.row{flex-wrap:wrap;gap:5px}
.row .mono{font-size:13px}aside{max-height:270px;overflow-y:auto}#detail{scroll-margin-top:12px}pre{font-size:12px}label{font-size:13px;gap:8px}
}
</style></head><body><main>
<header><div><div class="eyebrow">AGY 1.5.30 · LINUX X64</div><h1>模型为什么会走到下一步</h1>
<p>从原生分支追到 DSH 的执行路径。展开函数可查看实验起止地址。</p></div><span class="meta" id="build"></span></header>
<section><div class="flex"><h2>停止原因与重试决策</h2><small>以 4 次输出重试为例，假设已收到候选，且没有传输或参数解析错误。</small></div>
<div class="inputs"><label>停止原因<select id="raw"></select></label>
<label>已用额度<input type="range" min="0" max="4" value="0" id="used"><output id="count" for="used"></output></label></div>
<div class="stages" aria-live="polite"><div><small>AGY 协议枚举</small><strong id="proto"></strong></div>
<div><small>OneHarness 枚举</small><strong id="core"></strong></div><div><small>原生分支</small><strong id="direct"></strong></div>
<div><small>插件决策</small><strong id="projected"></strong></div></div><pre id="feedback"></pre></section>
<div class="layout"><aside><div class="flex"><b>实现路径</b><small id="total"></small></div><nav id="groups"></nav></aside>
<article id="detail"><div class="flex"><h2 id="topic"></h2><small id="topic-no"></small></div>
<h3>原生 Go 代码位置</h3><div id="native"></div><h3>DSH 宿主与提供商</h3><div id="host"></div>
<h3>agy-mode 插件</h3><div id="plugin"></div><h3>对应回归</h3><div id="tests"></div></article></div>
<footer>原生证据来自固定版本可执行文件的控制流与隔离片段模拟。语法树用于定位对应实现。判断行为是否一致还需核对双端实际请求。
<div id="identity" class="mono"></div></footer>
<script id="data" type="application/json">${packet}</script><script>(${render.toString()})()</script></main></body></html>`)
