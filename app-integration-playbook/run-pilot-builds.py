#!/usr/bin/env python3
"""Run the frozen recreation prompt in ten isolated local Codex sessions."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import random
import shutil
import signal
import subprocess
import tempfile
import time


MATRIX = (
    ('gpt-6.2-sol', 'medium'),
    ('gpt-6-luna', 'low'),
    ('gpt-6.2-sol', 'low'),
    ('gpt-6.2-sol', 'high'),
    ('gpt-6.2-astra', 'high'),
)
PROMPT = Path(__file__).with_name('canonical-collab-pilot-prompt.md')


def profile(workspace, runtime, codex_home, node_root, codex_binary):
    quoted = lambda value: json.dumps(str(value))
    return f'''default_permissions = "pilot"
approval_policy = "never"
web_search = "disabled"
allow_login_shell = false
cli_auth_credentials_store = "file"

[features]
network_proxy = true
apps = false
plugins = false
remote_plugin = false
skill_search = false
skill_mcp_dependency_install = false
skip_host_skill_discovery = true
omit_skill_descriptions = true
multi_agent_v2 = false

[agents]
enabled = false

[permissions.pilot.filesystem]
":minimal" = "read"
"/private/tmp" = "deny"
"/tmp" = "deny"
{quoted(workspace)} = "write"
{quoted(runtime)} = "write"
{quoted(codex_home / 'auth.json')} = "deny"
{quoted(codex_home / 'config.toml')} = "deny"
{quoted(node_root)} = "read"
{quoted(codex_binary.parent.parent)} = "read"
"/System/Library/OpenSSL" = "read"

[permissions.pilot.network]
enabled = true
mode = "limited"

[permissions.pilot.network.domains]
"registry.npmjs.org" = "allow"
'''


def run_builder(slot, model, effort, args, output, runs, prompt, arm=None):
    run_id = '-'.join(filter(None, (f'{slot:02d}', arm, model, effort)))
    evidence = output / run_id
    evidence.mkdir()
    root = runs / run_id
    workspace, runtime, codex_home = (root / name for name in ('workspace', 'runtime', 'codex'))
    for directory in (workspace, runtime / 'home', runtime / 'tmp', codex_home):
        directory.mkdir(parents=True, mode=0o700)
    auth_copy = codex_home / 'auth.json'
    shutil.copyfile(args.auth, auth_copy)
    auth_copy.chmod(0o600)
    config = profile(workspace, runtime, codex_home, args.node_bin.parent, args.codex)
    (codex_home / 'config.toml').write_text(config)
    (evidence / 'permissions.toml').write_text(config)
    env = {
        'PATH': f'{args.node_bin}:/usr/bin:/bin:/usr/sbin:/sbin',
        'HOME': str(runtime / 'home'), 'TMPDIR': str(runtime / 'tmp'), 'CODEX_HOME': str(codex_home),
        'npm_config_registry': 'https://registry.npmjs.org',
    }
    command = [str(args.codex), 'exec', '--ephemeral', '--skip-git-repo-check', '--json', '--color', 'never',
               '-C', str(workspace), '-m', model, '-c', f'model_reasoning_effort="{effort}"', '-']
    start = time.monotonic()
    receipt = {'id': run_id, 'model': model, 'reasoning': effort, 'workspace': str(workspace),
               'started_at': datetime.now(timezone.utc).isoformat(), 'prompt_sha256': hashlib.sha256(prompt).hexdigest(),
               'budget_seconds': args.timeout, 'human_interventions': 0}
    if arm:
        receipt.update(prompt_arm=arm, pair=(slot + 1) // 2)

    def save_receipt():
        temporary = evidence / 'run.json.tmp'
        temporary.write_text(json.dumps(receipt, indent=2) + '\n')
        temporary.replace(evidence / 'run.json')

    save_receipt()
    print(f'{run_id} started', flush=True)
    try:
        with (evidence / 'events.jsonl').open('wb') as events, (evidence / 'stderr.log').open('wb') as stderr:
            with subprocess.Popen(command, cwd=workspace, env=env, stdin=subprocess.PIPE, stdout=events,
                                  stderr=stderr, start_new_session=True) as process:
                try:
                    process.communicate(prompt, timeout=args.timeout)
                except subprocess.TimeoutExpired:
                    receipt['timed_out'] = True
                    os.killpg(process.pid, signal.SIGTERM)
                    try:
                        process.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        os.killpg(process.pid, signal.SIGKILL)
                        process.wait()
                receipt['exit_code'] = process.returncode
    finally:
        auth_copy.unlink(missing_ok=True)
        receipt['elapsed_seconds'] = round(time.monotonic() - start, 2)
        receipt['finished_at'] = datetime.now(timezone.utc).isoformat()
        save_receipt()
    print(f'{run_id} exited {receipt["exit_code"]} after {receipt["elapsed_seconds"]}s', flush=True)


def insert_before(prompt, block, anchor, separator):
    assert prompt.count(anchor) == 1, 'Expected one insertion point in the frozen prompt'
    return prompt.replace(anchor, block.strip() + separator + anchor, 1)


def paired_prompt_matrix(prompt, contract, output, browser_contract=None, behavior_contract=None):
    fresh_room = insert_before(prompt, contract, b'- `PATCH <room>/document` accepts ', b'\n')
    if browser_contract:
        browser = insert_before(fresh_room, browser_contract, b'## What the document agent should do', b'\n\n')
        variants = {'x-plus-c': fresh_room, 'x-plus-k': browser}
        if behavior_contract:
            refined = insert_before(browser, behavior_contract, b'## What the document agent should do', b'\n\n')
            variants = {'x-plus-k': browser, 'x-plus-k-behaviors': refined}
    else:
        variants = {'x': prompt, 'x-plus-c': fresh_room}
    for arm, content in variants.items():
        (output / f'prompt-{arm}.md').write_bytes(content)
    rng = random.Random(20261129)
    settings = []
    for _ in range(5):
        pair = list(variants)
        rng.shuffle(pair)
        settings.extend(('gpt-6.2-sol', 'medium', variants[arm], arm) for arm in pair)
    return settings


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--node-bin', required=True, type=Path, help='Directory containing Node.js and npm')
    parser.add_argument('--codex', required=True, type=Path)
    parser.add_argument('--auth', required=True, type=Path, help='Existing Codex CLI file credential')
    parser.add_argument('--timeout', type=int, default=3600)
    parser.add_argument('--workers', type=int, default=len(MATRIX))
    parser.add_argument('--fresh-room-contract', type=Path, help='Run five paired x versus x+c trials using this addition')
    parser.add_argument('--browser-contract', type=Path, help='Compare x+c versus x+k using these browser clauses')
    parser.add_argument('--behavior-contract', type=Path, help='Compare x+k with this additional behavior guidance')
    args = parser.parse_args()
    if args.browser_contract and not args.fresh_room_contract:
        parser.error('--browser-contract requires --fresh-room-contract')
    if args.behavior_contract and not args.browser_contract:
        parser.error('--behavior-contract requires --browser-contract')
    args.output = args.output.resolve()
    args.output.mkdir(parents=True, exist_ok=True)
    args.node_bin, args.codex, args.auth = (path.resolve(strict=True) for path in (args.node_bin, args.codex, args.auth))
    runs = Path(tempfile.mkdtemp(prefix='superdoc-build-pilot-', dir='/private/tmp'))
    prompt = PROMPT.read_bytes()
    (args.output / 'workspace-root.txt').write_text(f'{runs}\n')
    if args.fresh_room_contract:
        browser_contract = args.browser_contract.read_bytes() if args.browser_contract else None
        behavior_contract = args.behavior_contract.read_bytes() if args.behavior_contract else None
        settings = paired_prompt_matrix(
            prompt, args.fresh_room_contract.read_bytes(), args.output, browser_contract, behavior_contract
        )
    else:
        settings = [(model, effort, prompt, None) for model, effort in MATRIX + MATRIX[1:] + MATRIX[:1]]
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = []
        for slot, (model, effort, content, arm) in enumerate(settings, 1):
            futures.append(pool.submit(run_builder, slot, model, effort, args, args.output, runs, content, arm))
            time.sleep(2)
        for future in futures:
            future.result()


if __name__ == '__main__':
    main()
