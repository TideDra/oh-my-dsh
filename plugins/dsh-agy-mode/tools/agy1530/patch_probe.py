"""Compare 1.5.30 to 1.5.31 in throwaway CLI homes on scripted loopback SSE.

No actual model, daily configuration, remote messaging or user task input.
Only digests, visible name changes and controlled model-routing results escape.
"""
import argparse
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import tempfile
import threading
import time

from metadata import BUILDS, require


def digest(data):
    if not isinstance(data, bytes):
        data = json.dumps(data, sort_keys=True, separators=(',', ':')).encode()
    return hashlib.sha256(data).hexdigest()


def verify(path, version):
    with path.open('rb') as file:
        value = hashlib.file_digest(file, 'sha256').hexdigest()
    require(BUILDS.get(value) == version, 'wrong build for ' + version)
    return value


PLAN = [
    dict(action='add', name='reader', n=2, brief='Inspect a fixture'),
    dict(action='model', name='reader', model='gemini-3.8-flash-medium'),
    dict(action='model', name='all', model='gemini-4-argon-high'),
    dict(action='kill', name='reader'),
]


def compare_one(path, version, home):
    fingerprint = verify(path, version)
    app = home / '.gemini/antigravity-cli'
    cwd = home / 'work'
    cwd.mkdir()
    app.mkdir(parents=True)
    (app / 'last_check.timestamp').touch()
    settings = dict(modelProvider='gemini', agentMode='auto', experimental=dict(skills=True))
    (app / 'settings.json').write_text(json.dumps(settings))
    env = dict(HOME=str(home), PATH=os.environ['PATH'], LANG='C.UTF-8', TZ='UTC',
               XDG_CONFIG_HOME=str(home / 'config'), XDG_CACHE_HOME=str(home / 'cache'),
               XDG_STATE_HOME=str(home / 'state'), TMPDIR=str(home),
               GEMINI_API_KEY='local-fixture', GEMINI_CLI_TRUST_WORKSPACE='true')
    require(subprocess.check_output([path, '--version'], cwd=cwd, env=env, text=True, timeout=8).strip() == version,
            'bad CLI version')
    requests = []
    failures = []

    def respond(body):
        require(len(requests) <= 15, 'unexpected model loop')
        prompt = body['systemInstruction']['parts'][0]['text']
        if '<swarm_worker>' in prompt:
            return {'text': 'Worker idle'}
        history = [part['functionResponse'] for msg in body['contents'] for part in msg['parts']
                   if 'functionResponse' in part]
        n = len(history)
        if n >= len(PLAN):
            return {'text': 'Done'}
        # Workers must have returned to the board before switching.
        if n:
            time.sleep(0.8)
        return {'functionCall': {'name': 'swarm', 'args': PLAN[n], 'id': 'tool' + str(n)},
                'thoughtSignature': 'YWJjZA=='}

    class Mock(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            if 'enerateContent' not in self.path:
                self.send_error(404)
                return
            try:
                request = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                requests.append((self.path.split('?')[0], request))
                part = respond(request)
            except Exception as exc:
                failures.append(type(exc).__name__)
                part = {'text': 'Stop'}
            reply = {'content': {'role': 'model', 'parts': [part]}, 'finishReason': 'STOP'}
            self.send_response(200)
            self.send_header('Content-Type', 'text/event-stream')
            self.end_headers()
            self.wfile.write(('data: ' + json.dumps({'candidates': [reply]}) + '\n\n').encode())

    server = ThreadingHTTPServer(('127.0.0.1', 0), Mock)
    thread = threading.Thread(target=server.serve_forever, args=(0.04,), daemon=True)
    thread.start()
    env['GOOGLE_GEMINI_BASE_URL'] = f'http://127.0.0.1:{server.server_port}'
    try:
        # Default permission checks are kept. The only synthetic actions
        # affect two empty local board participants within this test home.
        cmd = [path, '--model', 'gemini-4-hydrogen', '--effort', 'xhigh',
               '--prompt=Test a local board with two readers and model changes.']
        with subprocess.Popen(cmd, cwd=cwd, env=env, start_new_session=True,
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                              stdin=subprocess.DEVNULL) as child:
            try:
                require(child.wait(35) == 0, 'reference exited unsuccessfully')
            finally:
                if child.poll() is None:
                    os.killpg(child.pid, signal.SIGKILL)
                    child.wait()
    finally:
        server.shutdown()
        server.server_close()
        thread.join()
    verify(path, version)
    require(not failures and requests, 'incomplete test traffic')
    first = requests[0][1]
    setup = first['generationConfig']
    prompt = first['systemInstruction']['parts'][0]['text']
    identity = re.search(r'Conversation ID: ([a-f0-9-]{36})', prompt)[1]
    require('/brain/' + identity in prompt, 'wrong conversation root')
    prompt = prompt.replace(identity, '<conversation>').replace(str(home), '<home>')
    tools = first['tools'][0]['functionDeclarations']
    names = [t['name'] for t in tools]
    require(len(names) == len(set(names)) == 15, 'changed tool count')
    skills = {str(f.relative_to(app / 'builtin')): digest(f.read_bytes())
              for f in (app / 'builtin').rglob('*') if f.is_file() and f.name not in ['.manifest', '.checksum']}
    routes = {}
    calls = {}
    for route, body in requests:
        prompt_text = body['systemInstruction']['parts'][0]['text']
        if '<swarm_worker>' in prompt_text:
            name = re.search(r'You are (reader-[12]),', prompt_text)[1]
            effort = body['generationConfig']['thinkingConfig']['thinkingLevel']
            model = re.search(r'models/([^:/]+)', route)[1]
            routes.setdefault(name, []).append([model, effort])
            continue
        for msg in body['contents']:
            for p in msg['parts']:
                if 'functionResponse' in p:
                    fc = p['functionResponse']
                    calls[fc['id']] = fc['response']
    require(set(calls) == {'tool0', 'tool1', 'tool2', 'tool3'}, 'missing model routing results')
    require(set(routes) == {'reader-1', 'reader-2'}, 'missing worker')
    expected = [['gemini-4-hydrogen', 'XHIGH']]
    if version == '1.5.31':
        expected += [['gemini-3.8-flash', 'MEDIUM'], ['gemini-4-argon', 'HIGH']]
    for worker, history in routes.items():
        require(history == expected, worker + ' route mismatch')
    for n, target in enumerate(('reader', 'all'), 1):
        result = calls['tool' + str(n)]
        if version == '1.5.30':
            require('no swarm member named "' + target + '"' in result['error'], 'wrong old switch response')
        else:
            require(json.loads(result['output']) == {'status': 'switched', 'names': sorted(routes),
                                                     'model': PLAN[n]['model']}, 'wrong new switch response')
    record = {'sha256': fingerprint, 'requests': len(requests), 'routes': routes, 'tool_order': names,
              'prompt_sha256': digest(prompt.encode()), 'settings': setup, 'files': len(skills)}
    return record, prompt, {t['name']: t for t in tools}, skills


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('baseline', type=Path)
    parser.add_argument('patch', type=Path)
    parser.add_argument('--out', type=Path)
    parser.add_argument('--check', type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='agy-30-') as home:
        a, p, tools, skills = compare_one(args.baseline.resolve(), '1.5.30', Path(home))
    with tempfile.TemporaryDirectory(prefix='agy-31-') as home:
        b, q, next_tools, next_skills = compare_one(args.patch.resolve(), '1.5.31', Path(home))
    require(a['tool_order'] == b['tool_order'] and a['settings'] == b['settings'], 'unexpected version delta')
    delta = {key: [k for k in sorted(tools[key].keys() | next_tools[key].keys())
                   if tools[key].get(k) != next_tools[key].get(k)] for key in tools}
    changes = {k: v for k, v in delta.items() if v}
    require(changes == {'swarm': ['description']}, 'unaccounted tool changes')
    guide = lambda text: [line for line in text.splitlines() if not line.startswith('- antigravity-guide (')]
    require(p != q and guide(p) == guide(q), 'unexpected system instruction change')
    report = {'1.5.30': a, '1.5.31': b, 'changed_tool_fields': changes,
              'changed_system_entries': ['antigravity-guide'],
              'builtin_diff': {name: [skills.get(name), next_skills.get(name)]
                               for name in sorted(skills.keys() | next_skills.keys())
                               if skills.get(name) != next_skills.get(name)}}
    if args.out:
        args.out.write_text(json.dumps(report, sort_keys=True, indent=2) + '\n')
    if args.check:
        require(json.loads(args.check.read_text()) == report, 'version probe differs from evidence')
    print('Verified', a['requests'], '+', b['requests'], 'requests and', len(report['builtin_diff']), 'file changes')


if __name__ == '__main__':
    main()
