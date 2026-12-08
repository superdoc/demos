import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(new URL('../server/package.json', import.meta.url));
const JSZip = require('jszip');
const { DOMParser } = require('@xmldom/xmldom');
const wordNamespace = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
export const agentModel = process.env.AGENT_EVAL_MODEL ?? 'gpt-5.5';
export const parseXml = (xml) => new DOMParser().parseFromString(xml, 'application/xml');
export const word = (node, name) => Array.from(node.getElementsByTagNameNS(wordNamespace, name));
export const text = (node) => word(node, 't').map((item) => item.textContent).join('');
export const bodyText = (body) => word(body, 'p').map(text).filter(Boolean);

async function waitFor(read, description, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  do {
    const result = await read();
    if (result) return result;
    await delay(250);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${description}`);
}

export async function startLiveAgentDemo(t) {
  if (process.env.AGENT_EVAL_BASE_URL) return new URL(process.env.AGENT_EVAL_BASE_URL).origin;
  assert.ok(process.env.OPENAI_API_KEY, 'Set OPENAI_API_KEY to run the live agent evals.');
  const reservation = createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const { port } = reservation.address();
  await new Promise((resolve) => reservation.close(resolve));

  const api = `http://127.0.0.1:${port}`;
  const store = await fs.mkdtemp(path.join(os.tmpdir(), 'superdoc-live-agent-'));
  const env = {
    ...process.env,
    PORT: String(port), LISTEN_HOST: '127.0.0.1', PUBLIC_ORIGIN: api, DOCUMENT_ROOT: store,
    OPENAI_BASE_URL: 'https://api.openai.com/v1', OPENAI_MODEL: agentModel,
    COLLABORATION_API: 'on', COLLABORATION_AGENT: 'on', COLLABORATION_AGENT_PRESENCE: 'on',
    COLLABORATION_AUTH: 'none', COLLABORATION_STORAGE: 'memory', COLLABORATION_DOCX: 'off',
  };
  delete env.ORBIT_ROOT;
  delete env.SUPERDOC_CLI_BIN;
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: new URL('../server/', import.meta.url), env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  for (const output of [child.stdout, child.stderr]) {
    output.on('data', (chunk) => { logs = (logs + chunk).slice(-8_000); });
  }
  const closed = once(child, 'close');
  t.after(async () => {
    try {
      child.kill('SIGTERM');
      const kill = setTimeout(() => child.kill('SIGKILL'), 5_000);
      await closed.finally(() => clearTimeout(kill));
    } finally {
      await fs.rm(store, { recursive: true, force: true });
    }
  });

  await waitFor(async () => {
    assert.equal(child.exitCode, null, logs);
    return fetch(`${api}/api/health`, { signal: AbortSignal.timeout(2_000) })
      .then((response) => response.ok, () => false);
  }, 'the demo backend', 20_000);
  return api;
}

async function request(url, { method = 'GET', payload, session, status = 200 } = {}) {
  const headers = {};
  if (session) headers.authorization = `Bearer ${session}`;
  if (payload !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(url, { method, headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(30_000) });
  if (response.status !== status) {
    assert.equal(response.status, status, `${method} ${new URL(url).pathname}: ${await response.text()}`);
  }
  return response;
}

export async function openEvalRoom(t, api) {
  const base = `${api}/api/rooms/eval-${randomUUID()}`;
  const document = await (await request(`${base}/document`, { method: 'POST', status: 201 })).json();
  const session = randomUUID();
  const documentTarget = { id: document.document_id, generation: document.generation };
  t.after(() => request(`${base}/document`, { method: 'DELETE', status: 204 }));
  assert.ok(documentTarget.id && Number.isInteger(documentTarget.generation), 'Expected document identity');
  assert.equal(document.agent_model, agentModel, 'The backend must advertise the expected document agent model');

  return {
    documentTarget,
    async native(operationId, args) {
      const response = await request(`${base}/document`, {
        method: 'PATCH', payload: { tool: 'superdoc_api_call', arguments: { operationId, args } },
      });
      return (await response.json()).result;
    },
    async snapshot() {
      const response = await request(`${base}/document`);
      const archive = await JSZip.loadAsync(await response.arrayBuffer());
      const parts = Object.fromEntries(await Promise.all(archive.file(/^word\/(document|header[^/]*|footer[^/]*|comments[^/]*)\.xml$/)
        .map(async (entry) => [entry.name, await entry.async('string')])));
      const body = parseXml(parts['word/document.xml']);
      return { archive, parts, body };
    },
    async ask(prompt, options = {}) {
      const accepted = await request(`${base}/jobs`, {
        method: 'POST', session, status: 202, payload: { prompt, isSuggesting: false, ...options },
      });
      const { id } = await accepted.json();
      const jobUrl = `${base}/jobs/${id}`;
      const result = await waitFor(async () => {
        const job = await (await request(jobUrl, { session })).json();
        return ['completed', 'failed', 'cancelled'].includes(job.status) && job;
      }, `a reply to ${JSON.stringify(prompt)}`, 150_000).catch(async (error) => {
        await request(jobUrl, { method: 'DELETE', session }).catch(() => {});
        throw error;
      });
      const reply = result.answer?.trim();
      t.diagnostic(`${prompt} → ${reply?.replaceAll(/\s+/g, ' ').slice(0, 240) || result.status}`);
      assert.equal(result.status, 'completed', result.error || `Agent job ${result.status}`);
      assert.ok(reply, 'The agent should give a user-facing reply');
      return reply;
    },
  };
}
