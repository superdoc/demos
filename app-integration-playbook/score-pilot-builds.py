#!/usr/bin/env python3
"""Score finished pilot apps using the evaluator's browser and live-agent suites."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import secrets
import signal
import socket
import subprocess
import threading
import time
import urllib.error
import urllib.request


ROOT = Path(__file__).resolve().parent.parent
MODEL = 'gpt-5.5'
SUITES = {
    'browser': (ROOT / 'app-integration-playbook/browser-parity.eval.mjs', 11),
    'live': (ROOT / 'canonical-collaboration-demo/tests/live-agent.eval.mjs', 11),
}
FRESH_ROOM_SUITE = ROOT / 'app-integration-playbook/fresh-room.eval.mjs'


def model_proxy(api_key, probe=None):
    token = secrets.token_urlsafe(24)

    class Proxy(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def reject(self, status, message):
            try:
                self.send_response(status)
                self.send_header('Content-Type', 'application/json')
                self.end_headers()
                self.wfile.write(json.dumps({'error': {'message': message}}).encode())
            except OSError:
                pass

        def do_POST(self):
            if self.headers.get('Authorization') != f'Bearer {token}':
                return self.reject(401, 'Missing evaluator session credential')
            if self.path not in ('/v1/responses', '/v1/audio/transcriptions'):
                return self.reject(404, 'The evaluator provides Responses and audio transcription')
            length = int(self.headers.get('Content-Length', '0'))
            if not 0 < length <= 8_000_000:
                return self.reject(413, 'Request exceeds evaluator body budget')
            body = self.rfile.read(length)
            if self.path == '/v1/responses':
                try:
                    config = json.loads(body)
                    pinned = config['model'] == MODEL and config['reasoning']['effort'] == 'medium'
                except (KeyError, TypeError, ValueError):
                    pinned = False
                if not pinned:
                    return self.reject(400, f'Use {MODEL} with medium reasoning for this pilot')
            with self.server.call_lock:
                if self.server.calls >= 170:
                    return self.reject(429, 'Evaluator request budget reached')
                self.server.calls += 1
                if self.path == '/v1/responses' and probe and probe.encode() in body:
                    self.server.probe_calls += 1
            request = urllib.request.Request('https://api.openai.com' + self.path, data=body, headers={
                'Authorization': f'Bearer {api_key}',
                'Content-Type': self.headers['Content-Type'],
            })
            try:
                upstream = urllib.request.urlopen(request, timeout=95)
            except urllib.error.HTTPError as error:
                upstream = error
            except OSError:
                return self.reject(502, 'Could not reach OpenAI')
            try:
                with upstream:
                    self.send_response(upstream.status)
                    self.send_header('Content-Type', upstream.headers.get('Content-Type', 'application/json'))
                    self.end_headers()
                    while chunk := upstream.read1(65_536):
                        self.wfile.write(chunk)
                        self.wfile.flush()
            except (OSError, ValueError):
                pass

    proxy = ThreadingHTTPServer(('127.0.0.1', 0), Proxy)
    proxy.calls = 0
    proxy.probe_calls = 0
    proxy.call_lock = threading.Lock()
    thread = threading.Thread(target=proxy.serve_forever, kwargs={'poll_interval': 0.1}, daemon=True)
    thread.start()
    return proxy, token


def stop(process):
    if process.poll() is not None:
        return
    os.killpg(process.pid, signal.SIGTERM)
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        os.killpg(process.pid, signal.SIGKILL)
        process.wait()


def sandbox_command(codex, workspace, arguments):
    return [str(codex), 'sandbox', '-P', 'pilot', '-C', str(workspace), '--', *arguments]


def run_to_log(command, log, env, timeout, cwd):
    with subprocess.Popen(command, cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT, start_new_session=True) as process:
        try:
            output, _ = process.communicate(timeout=timeout)
            code = process.returncode
        except subprocess.TimeoutExpired:
            stop(process)
            output, _ = process.communicate()
            code = 124
    log.write_bytes(output)
    return code


def runtime_sandbox(workspace, runtime, node_bin, app_port, proxy_port, collaboration_port=None):
    paths = [workspace, runtime, node_bin.parent]
    readable = ' '.join(f'(subpath {json.dumps(str(item))})' for item in paths)
    app_ports = [app_port, collaboration_port] if collaboration_port else [app_port]
    outbound = ' '.join(f'(remote tcp "localhost:{port}")' for port in [*app_ports, proxy_port])
    bindings = ' '.join(f'(local ip "localhost:{port}")' for port in app_ports)
    return f'''(version 1)(allow default)
(deny file-read* (subpath "/Users") (subpath "/private/tmp") (subpath "/Volumes"))
(allow file-read-metadata)
(allow file-read* {readable})
(deny file-write*)
(allow file-write* (subpath {json.dumps(str(workspace))}) (subpath {json.dumps(str(runtime))}) (literal "/dev/null"))
(deny network-outbound)
(allow network-outbound {outbound})
(deny network-bind)
(allow network-bind {bindings})'''


def run_scores(evidence, args):
    receipt = json.loads((evidence / 'run.json').read_text())
    workspace = Path(receipt['workspace'])
    codex_home = workspace.parent / 'codex'
    runtime = workspace.parent / 'runtime'
    score = {'id': receipt['id'], 'startable': False, 'status': 'blocked', 'suites': {}}
    fresh_room = bool(getattr(args, 'fresh_room_check', False))
    probe = secrets.token_hex(12) if fresh_room else None
    if fresh_room:
        score['fresh_room'] = {'docx_ready': False, 'live_request_observed': False, 'agent_replied': False}
    child_env = {
        'PATH': f'{args.node_bin}:/usr/bin:/bin:/usr/sbin:/sbin',
        'HOME': str(runtime / 'home'), 'TMPDIR': str(runtime / 'tmp'), 'CODEX_HOME': str(codex_home),
        'npm_config_registry': 'https://registry.npmjs.org',
    }
    try:
        if not (workspace / 'package.json').is_file():
            score['blocker'] = 'No root package.json'
            return
        command = sandbox_command(args.codex, workspace, ['/bin/sh', '-c', 'npm ci --no-audit --no-fund && npm run build'])
        score['build_exit'] = run_to_log(command, evidence / 'build.log', child_env, 450, workspace)
        if score['build_exit']:
            score['blocker'] = 'Clean install or production build failed'
            return

        with socket.socket() as listener, socket.socket() as collaboration:
            listener.bind(('127.0.0.1', 0))
            port = listener.getsockname()[1]
            collaboration.bind(('127.0.0.1', 0))
            collaboration_port = collaboration.getsockname()[1]
        proxy, token = model_proxy(args.api_key, probe)
        try:
            proxy_port = proxy.server_port
            app_url = f'http://127.0.0.1:{port}'
            child_env.update({'PORT': str(port), 'LISTEN_HOST': '127.0.0.1', 'PUBLIC_ORIGIN': app_url,
                              'COLLAB_PORT': str(collaboration_port), 'HOCUSPOCUS_PORT': str(collaboration_port),
                              'OPENAI_API_KEY': token, 'OPENAI_BASE_URL': f'http://127.0.0.1:{proxy_port}/v1',
                              'OPENAI_MODEL': MODEL})
            policy = runtime_sandbox(workspace, runtime, args.node_bin, port, proxy_port, collaboration_port)
            launch = ['/usr/bin/sandbox-exec', '-p', policy, str(args.node_bin / 'npm'), 'run', 'start']
            with (evidence / 'server.log').open('wb') as server_log:
                server = subprocess.Popen(launch, cwd=workspace, env=child_env, stdin=subprocess.DEVNULL,
                                          stdout=server_log, stderr=subprocess.STDOUT, start_new_session=True)
                try:
                    deadline = time.monotonic() + 30
                    while time.monotonic() < deadline and server.poll() is None:
                        try:
                            with urllib.request.urlopen(app_url, timeout=2) as response:
                                if response.status == 200:
                                    score['startable'] = True
                                    break
                        except OSError:
                            time.sleep(0.25)
                    if not score['startable']:
                        score['blocker'] = 'App did not serve HTTP on its assigned port'
                        return

                    test_env = {**os.environ, 'APP_EVAL_URL': app_url, 'AGENT_EVAL_BASE_URL': app_url,
                                'AGENT_EVAL_MODEL': MODEL, 'APP_EVAL_ARTIFACTS': str(evidence / 'screenshots')}
                    test_env.pop('OPENAI_API_KEY', None)
                    if fresh_room:
                        log = evidence / 'fresh-room.tap'
                        code = run_to_log([str(args.node_bin / 'node'), '--test', str(FRESH_ROOM_SUITE)], log,
                                          {**test_env, 'AGENT_EVAL_PROBE': probe}, 200, ROOT)
                        tap = log.read_text(errors='replace')
                        score['fresh_room'] = {
                            'docx_ready': '# fresh-room-docx-ready\n' in tap,
                            'live_request_observed': proxy.probe_calls > 0,
                            'agent_replied': '# fresh-room-agent-replied\n' in tap,
                            'exit_code': code,
                        }
                    for name, (suite, expected) in SUITES.items():
                        log = evidence / f'{name}.tap'
                        command = [str(args.node_bin / 'node'), '--test']
                        if pattern := getattr(args, 'test_pattern', None):
                            command.append(f'--test-name-pattern={pattern}')
                        code = run_to_log([*command, str(suite)], log, test_env, 850, ROOT)
                        tap = log.read_text(errors='replace')
                        passed = re.search(r'^# pass (\d+)$', tap, re.M)
                        failures = re.findall(r'^not ok \d+ - (.+)$', tap, re.M)
                        score['suites'][name] = {'passed': int(passed[1]) if passed else 0, 'total': expected,
                                                  'exit_code': code, 'failed_cases': failures}
                    score['status'] = 'scored'
                finally:
                    stop(server)
        finally:
            score['model_requests'] = proxy.calls
            proxy.shutdown()
            proxy.server_close()
    except (OSError, ValueError) as error:
        score['blocker'] = str(error)
    finally:
        (evidence / 'score.json').write_text(json.dumps(score, indent=2) + '\n')
        print(f'{receipt["id"]} {score["status"]} ' + ', '.join(
            f'{name} {suite["passed"]}/{suite["total"]}' for name, suite in score['suites'].items()), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--builders', required=True, type=Path)
    parser.add_argument('--node-bin', required=True, type=Path)
    parser.add_argument('--codex', required=True, type=Path)
    parser.add_argument('--count', type=int, default=10)
    parser.add_argument('--fresh-room-check', action='store_true')
    args = parser.parse_args()
    args.builders, args.node_bin, args.codex = (item.resolve(strict=True) for item in (args.builders, args.node_bin, args.codex))
    args.api_key = os.environ['OPENAI_API_KEY']
    scored = {}
    with ThreadPoolExecutor(max_workers=3) as pool:
        while len(scored) < args.count:
            for run in sorted(args.builders.glob('[0-9]*')):
                if run.name in scored or not (run / 'run.json').exists():
                    continue
                if json.loads((run / 'run.json').read_text()).get('finished_at'):
                    if (run / 'score.json').exists():
                        scored[run.name] = None
                        continue
                    scored[run.name] = pool.submit(run_scores, run, args)
            if len(scored) < args.count:
                time.sleep(2)
        for future in scored.values():
            if future:
                future.result()


if __name__ == '__main__':
    main()
