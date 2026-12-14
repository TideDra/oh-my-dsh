// One isolated pair per process. Run through compare-responses.py --capture.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startMockResponsesServer } from './mock-responses.mjs'
import { resolveDshNodeModules, resolveOptionalCodexBinary } from './resolve-dsh-root.mjs'

const [model, scenario, directory] = process.argv.slice(2)
const root = fileURLToPath(new URL('../', import.meta.url))
const binary = resolveOptionalCodexBinary()
const run = promisify(execFile)
if (!binary || (await run(binary, ['--version'])).stdout.trim() !== 'codex-cli 0.177.4') {
  throw new Error('Set CODEX_BINARY_PATH to the native codex-cli 0.177.4 binary')
}
const scripts = {
  sessions: 'const r=await tools.exec_command({cmd:"sleep 2",yield_time_ms:250});store("s",r.session_id);text(Boolean(r.session_id))',
  exec: 'text(42)', module: 'export const answer = 42; text(answer)',
  error: 'throw new Error("sample")', settle: 'text(typeof as_settled)',
  nested: 'text(await tools.exec_command({cmd:"echo ok"}))',
  trunc: 'text(await tools.exec_command({cmd:"seq 1 60",max_output_tokens:12}))',
  image: 'image((await tools.view_image({path:"dot.png"})).image_url)',
  patch: 'text(await tools.apply_patch("*** Begin Patch\\n*** Add File: probe.txt\\n+ok\\n*** End Patch"))',
  clock: 'text(await tools.clock__curr_time({}))', list: 'text(ALL_TOOLS.map(t=>t.name))',
  phase: 'text(42)', reason: 'text(42)',
}
const extra = {
  phase: {type:'message',id:'msg_test',role:'assistant',phase:'commentary',content:[{type:'output_text',text:'Working.',annotations:[]}],status:'completed'},
  reason: {type:'reasoning',id:'rs_test',summary:[],encrypted_content:'synthetic_reasoning'},
}
const calls = {
  tools: { name: 'list_agent_models', args: {} },
  encrypted: { name: 'spawn_agent', namespace: 'collaboration', encrypted: true,
    args: {task_name: 'audit', message: 'opaque_fixture_42', fork_turns: 'none'} },
  fork: { name: 'spawn_agent', namespace: 'collaboration',
    args: {task_name: 'audit', message: 'opaque_fixture_42', fork_turns: 'all'} },
  implicit: { name: 'spawn_agent', namespace: 'collaboration',
    args: {task_name: 'audit', message: 'opaque_fixture_42', fork_turns: 'none'} },
  unqualified: { name: 'spawn_agent',
    args: {task_name: 'audit', message: 'opaque_fixture_42', fork_turns: 'none'} },
  plaintext: { name: 'spawn_agent', namespace: 'collaboration', encrypted: false,
    args: {task_name: 'audit', message: 'Read the task.', fork_turns: 'none'} },
  notify: { name: 'send_message_to_user_async', namespace: 'functions', args: {message:'Fixture notification'} },
  question: { name: 'request_user_input_async', namespace: 'functions',
    args: {questions:[{title:'Select colour',options:['Blue','Green']}]} },
}
const first = scenario === 'latefork' ? {input:'text(42)'}
  : scenario === 'processfork' ? {input:scripts.sessions}
  : calls[scenario] ?? (scripts[scenario] && {input:scripts[scenario]})
// Native exec can tear down a just-started fork if the parent finishes
// before its child issues a request. Synchronize the fixture, not the agents.
let child
const server = await startMockResponsesServer(async (body, index) => {
  if (index === 0) child = Promise.withResolvers()
  if (scenario === 'sessions' && index === 1) return {kind:'tool_calls', calls:[
    {input:'text((await tools.write_stdin({session_id:load("s"),chars:""})).exit_code)'},
  ]}
  if (['latefork', 'processfork'].includes(scenario) && index === 1) return {kind:'tool_calls', calls:[calls.fork]}
  if (index === 0 && first) return {kind:'tool_calls', calls:[first], extra:extra[scenario]}
  if (body.client_metadata?.parent_turn_id) child.resolve()
  else if (body.input?.some(i => i.name === 'spawn_agent') && scenario !== 'unqualified') {
    let timeout
    await Promise.race([child.promise, new Promise(resolve => { timeout = setTimeout(resolve, 4000) })])
    clearTimeout(timeout)
  }
  return {kind:'final_text', text:'Wire check ok.'}
})
const home = mkdtempSync(join(tmpdir(), 'codex-pair-home-'))
const cwd = mkdtempSync(join(tmpdir(), 'codex-pair-work-'))
const prefix = resolve(directory, model + '-' + scenario)
const save = side => {
  const rows = server.capturedRequests.splice(0).map(({headers,url,body}) => ({headers:Object.keys(headers),url,body}))
  writeFileSync(prefix + '-' + side + '.json', JSON.stringify(rows))
}
const prior = process.cwd()
const nm = resolveDshNodeModules()
const load = name => import(join(nm,'@deepseek-ai',name,'lib/index.js'))
const sandbox = scenario === 'workspace' ? 'workspace-write' : 'danger-full-access'
const effort = ['ultra','persistent'].includes(scenario) ? scenario : 'high'
let host
try {
  process.chdir(cwd)
  writeFileSync('.git','')
  if (scenario === 'image') writeFileSync('dot.png',Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'))
  Object.assign(process.env,{DSH_HOME:home,DSH_TELEMETRY_DISABLED:'1',OPENAI_API_KEY:'local-fixture',OPENAI_BASE_URL:server.baseUrl})
  delete process.env.DSH_REASONING_EFFORT
  delete process.env.DSH_EVAL_REASONING_EFFORT
  const config = readFileSync(join(root,'eval/codex-config.toml'),'utf8')
  if (!config.includes('http://host.docker.internal:4141/v1')) throw Error('Unexpected proxy config')
  writeFileSync(join(home,'config.toml'),config.replace('http://host.docker.internal:4141/v1',server.baseUrl))
  // headless.patch.yml disables the host goal tools. Match that capability
  // on the CLI as well, independent of whether it can open its state database.
  const cli = run(binary,['--disable','goals','-a',scenario==='workspace'?'on-request':'never','exec',...(scenario.endsWith('fork')?[]:['--ephemeral']),'--skip-git-repo-check',
    '-s',sandbox,'-m',model,'-c','model_reasoning_effort="'+effort+'"','Hello high mode'],
    {env:{...process.env,CODEX_HOME:home},timeout:18000})
  cli.child.stdin.end()
  await cli
  save('native')
  if (scenario==='patch') renameSync('probe.txt','probe-native.txt')
  const {runProfile} = await import(join(nm,'@deepseek-ai/dsh/lib/profile-boot.js'))
  const {loadLayeredEnv} = await load('dsh-app-boot')
  const {SessionId} = await load('dsh-session')
  const {createUserMessage, ReasoningEffortId} = await load('dsh-llm')
  const {setApprovalPolicy} = await load('dsh-user-approval')
  const {setSandboxMode} = await load('dsh-sandbox-policy')
  const patch = join(home,'probe.yml')
  writeFileSync(patch,JSON.stringify([
    {id:'headless-startup',disabled:true},{id:'headless-runner',disabled:true},
    {id:'sandbox-policy',name:'@deepseek-ai/dsh-sandbox-policy',inject:[],config:{mode:'workspace-write',workspaceRoot:cwd}},
    {id:'llm-pi-ai',name:'@deepseek-ai/dsh-llm-pi-ai',config:{providers:{'codex-wire-proxy':{
      displayName:'Local capture',apiKeyEnv:'OPENAI_API_KEY',api:'openai-responses',transport:'sse',baseURL:server.baseUrl,
      models:[{id:model,name:model,contextWindow:272000,maxTokens:128000,input:['text','image'],
        reasoningEfforts:{off:'none',low:'low',medium:'medium',high:'high',xhigh:'xhigh',max:'max'}}],
    }}}}
  ]))
  host = await runProfile({environment:loadLayeredEnv('dsh'),profile:'headless',patchFiles:[join(root,'headless.patch.yml'),patch],args:[]})
  if (effort !== 'high') process.env.DSH_REASONING_EFFORT = effort
  const handle = await host.ctx.agents.create({sessionId:SessionId('wire-gpt6-high'),meta:{cwd},
    agentOptions:{provider:'codex-wire-proxy',model,reasoningEffort:ReasoningEffortId(scenario === 'persistent' ? 'off' : 'high')}})
  const agent = handle.agent
  setSandboxMode(agent.session,sandbox)
  setApprovalPolicy(agent.session,scenario==='workspace'?'ask':'never')
  agent.followup(createUserMessage({content:[{type:'text',text:'Hello high mode'}],source:{kind:'user'}}))
  await agent.whenIdle()
  await host.ctx.get('subagents')?.waitForTreeWork(agent)
  await agent.whenIdle()
  save('dsh')
  await handle.dispose()
} finally {
  await host?.ctx.fiber.dispose()
  await server.close()
  process.chdir(prior)
  for (const path of [cwd,home]) rmSync(path,{recursive:true,force:true})
}
