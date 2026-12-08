import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { after, before, test } from 'node:test';

const require = createRequire(new URL('../canonical-collaboration-demo/client/package.json', import.meta.url));
const { chromium } = require('playwright');
const JSZip = require('jszip');
const browserUrl = process.env.APP_EVAL_URL;
const apiUrl = process.env.AGENT_EVAL_BASE_URL ?? browserUrl;
const artifactDirectory = process.env.APP_EVAL_ARTIFACTS;
const viewport = { width: 1440, height: 960 };
const allowedOrigins = new Set([browserUrl, apiUrl].filter(Boolean).map((url) => new URL(url).origin));
let browser;
let roomNumber = 0;

before(async () => {
  assert.ok(browserUrl, 'Set APP_EVAL_URL to the running app');
  browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  if (artifactDirectory) await fs.mkdir(artifactDirectory, { recursive: true });
});
after(() => browser?.close());

async function newContext(options = {}) {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block', ...options });
  await context.route('**/*', (route) => allowedOrigins.has(new URL(route.request().url()).origin)
    ? route.continue() : route.abort());
  await context.routeWebSocket(/.*/, (socket) => {
    const origin = new URL(socket.url().replace(/^ws/, 'http')).origin;
    if (allowedOrigins.has(origin)) socket.connectToServer();
    else socket.close();
  });
  return context;
}

function scenario(name, run) {
  test(name, { timeout: 75_000 }, async (t) => {
    const room = `parity-${Date.now()}-${++roomNumber}`;
    const context = await newContext({ permissions: ['microphone', 'clipboard-read', 'clipboard-write'] });
    t.after(() => context.close());
    const page = await context.newPage();
    page.setDefaultTimeout(7_000);
    try {
      await page.goto(`${browserUrl}/?room=${room}`, { timeout: 15_000, waitUntil: 'domcontentloaded' });
      await run(page, room, t);
    } catch (error) {
      await capture(page, `failed-${roomNumber}`).catch(() => {});
      throw error;
    }
  });
}

function button(page, name) {
  const text = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return page.getByRole('button', { name: new RegExp(`^[^\\p{L}\\p{N}]*${text}[^\\p{L}\\p{N}]*$`, 'u') });
}
const promptBox = (page) => page.getByRole('textbox', { name: 'Prompt', exact: true });
const mode = (page) => page.getByRole('combobox', { name: 'Agent edit mode', exact: true });
const chat = (page) => page.getByRole('complementary', { name: 'Agent chat' })
  .or(page.locator('aside').filter({ has: promptBox(page) })).first();
const visible = (page, text) => page.getByText(text, { exact: true }).first().waitFor();
const roomPath = (room) => `${apiUrl}/api/rooms/${room}`;

async function capture(page, file) {
  if (artifactDirectory) await page.screenshot({ path: path.join(artifactDirectory, `${file}.png`), timeout: 12_000 });
}

async function checkedFetch(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(7_000) });
  assert.ok(response.ok, `${new URL(url).pathname} returned ${response.status}`);
  return response;
}

async function documentInfo(room) {
  return (await checkedFetch(`${roomPath(room)}/document/info`)).json();
}

async function exportedXml(room) {
  const response = await checkedFetch(`${roomPath(room)}/document`);
  const zip = await JSZip.loadAsync(await response.arrayBuffer());
  return zip.file('word/document.xml').async('string');
}

async function startBlank(page) {
  await button(page, 'New document').click();
  await button(page, 'Start blank').click();
  await visible(page, 'Untitled document.docx');
}

async function peerPage(room, t) {
  const peer = await newContext();
  t.after(() => peer.close());
  const page = await peer.newPage();
  page.setDefaultTimeout(7_000);
  await page.goto(`${browserUrl}/?room=${room}`, { timeout: 15_000, waitUntil: 'domcontentloaded' });
  return page;
}

async function eventually(check, description, timeout = 9_000) {
  const deadline = Date.now() + timeout;
  do {
    if (await check()) return;
    await delay(220);
  } while (Date.now() < deadline);
  assert.fail(description);
}

async function finishedJob(accepted, room) {
  assert.equal(accepted.status(), 202);
  const { id } = await accepted.json();
  const authorization = await accepted.request().headerValue('authorization');
  let job;
  await eventually(async () => {
    job = await (await checkedFetch(`${roomPath(room)}/jobs/${id}`, { headers: { authorization } })).json();
    return ['completed', 'failed', 'cancelled'].includes(job.status);
  }, 'The browser-submitted job should finish', 50_000);
  return job;
}

scenario('the default room shows the Word sample, toolbar, named greeting, and model composer', async (page) => {
  await visible(page, 'contract.docx');
  await visible(page, 'Mutual Agreement for Document Excellence');
  await promptBox(page).waitFor();
  await page.getByText(/how would you like to work on this document/i).first().waitFor();
  await button(page, 'More demos').or(page.getByRole('link', { name: 'More demos', exact: true })).first().waitFor();
  for (const name of ['Build this', 'Agent', 'References', 'Highlight metadata', 'Create reusable prompt', 'Voice mode']) {
    await button(page, name).waitFor();
  }
  await visible(page, 'gpt-5.5');
  assert.equal(await button(page, 'Send').isEnabled(), false);
  await capture(page, 'default');
});

scenario('New document offers blank and upload, and blanking preserves the document identity', async (page, room) => {
  await visible(page, 'contract.docx');
  const initial = await documentInfo(room);
  await button(page, 'New document').click();
  await button(page, 'Start blank').waitFor();
  await page.getByRole('button', { name: /^Upload DOCX/ }).waitFor();
  await capture(page, 'new-document');
  await button(page, 'Start blank').click();
  await visible(page, 'Untitled document.docx');
  const replaced = await documentInfo(room);
  assert.ok(initial.document_id);
  assert.equal(replaced.document_id, initial.document_id);
  assert.equal(replaced.generation, initial.generation + 1);
  assert.doesNotMatch(await exportedXml(room), /Mutual Agreement for Document Excellence/);
});

scenario('upload and Save As preserve a genuine DOCX and its text', async (page, room) => {
  await visible(page, 'contract.docx');
  const bytes = await fs.readFile(new URL('../canonical-collaboration-demo/server/assets/blank.docx', import.meta.url));
  const fixture = await JSZip.loadAsync(bytes);
  const xml = await fixture.file('word/document.xml').async('string');
  fixture.file('word/document.xml', xml.replace('</w:body>', '<w:p><w:r><w:t>Uploaded pilot sentence.</w:t></w:r></w:p></w:body>'));
  await button(page, 'New document').click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /^Upload DOCX/ }).click();
  await (await chooser).setFiles({ name: 'pilot-fixture.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: await fixture.generateAsync({ type: 'nodebuffer' }) });
  await visible(page, 'pilot-fixture.docx');
  await visible(page, 'Uploaded pilot sentence.');
  assert.match(await exportedXml(room), /Uploaded pilot sentence\./);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: /^Save As/ }).click();
  const downloaded = await download;
  assert.match(downloaded.suggestedFilename(), /\.docx$/i);
  const saved = await JSZip.loadAsync(await fs.readFile(await downloaded.path()));
  assert.match(await saved.file('word/document.xml').async('string'), /Uploaded pilot sentence\./);
});

scenario('two independent editors share real edits and report two agents and users', async (page, room, t) => {
  await startBlank(page);
  const peer = await peerPage(room, t);
  await visible(peer, 'Untitled document.docx');
  await promptBox(peer).waitFor();
  await visible(page, '2 users connected');
  await visible(page, '2 agents connected');
  await page.mouse.click(220, 230);
  await page.keyboard.insertText('Visible to both editors.');
  await visible(peer, 'Visible to both editors.');
  assert.match(await exportedXml(room), /Visible to both editors\./);
});

scenario('the agent panel docks and resizes independently of the document toolbar', async (page) => {
  await promptBox(page).waitFor();
  const panel = chat(page);
  const box = await panel.boundingBox();
  assert.ok(box && box.width >= 400 && box.width <= 565);
  assert.ok(Math.abs(box.x + box.width - viewport.width) <= 4);
  assert.ok(box.y >= 85 && box.y <= 155);
  const handle = await page.getByRole('separator', { name: /resize/i }).boundingBox();
  assert.ok(handle);
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x - 64, handle.y + handle.height / 2, { steps: 5 });
  await page.mouse.up();
  const wider = await panel.boundingBox();
  assert.ok(wider.width > box.width + 35, 'Dragging the grip left should widen the panel');
  await button(page, 'Agent').click();
  await panel.waitFor({ state: 'hidden' });
  await button(page, 'Agent').click();
  await panel.waitFor();
});

scenario('composer distinguishes reviewing from direct editing and supports multiline prompts', async (page) => {
  await promptBox(page).waitFor();
  assert.equal(await mode(page).inputValue(), 'direct');
  await mode(page).selectOption({ label: 'Agent is reviewing' });
  assert.equal(await mode(page).inputValue(), 'suggestion');
  await promptBox(page).fill('First line');
  await promptBox(page).press('Shift+Enter');
  await page.keyboard.insertText('Second line');
  assert.equal(await promptBox(page).inputValue(), 'First line\nSecond line');
  assert.equal(await button(page, 'Send').isEnabled(), true);
});

scenario('the attachment menu shows both options and previews a picked file', async (page) => {
  await button(page, 'Add attachment').click();
  const menu = page.getByRole('group', { name: 'Attachment type' });
  await menu.getByRole('button', { name: 'Image', exact: true }).waitFor();
  await capture(page, 'attachments');
  const chooser = page.waitForEvent('filechooser');
  await menu.getByRole('button', { name: 'File', exact: true }).click();
  await (await chooser).setFiles({ name: 'pilot-notes.md', mimeType: 'text/markdown', buffer: Buffer.from('A synthetic attachment.') });
  await visible(page, 'pilot-notes.md');
});

scenario('voice mode turns on and back off without clearing the prompt', async (page) => {
  await promptBox(page).fill('Keep this draft.');
  const voice = button(page, 'Voice mode');
  await voice.click();
  await eventually(async () => (await voice.getAttribute('aria-pressed')) === 'true', 'Voice mode should turn on');
  await voice.click();
  await eventually(async () => (await voice.getAttribute('aria-pressed')) === 'false', 'Voice mode should turn off');
  assert.equal(await promptBox(page).inputValue(), 'Keep this draft.');
});

scenario('the greeting has a working copy affordance', async (page) => {
  await button(page, 'Copy message').first().click();
  await button(page, 'Copied').first().waitFor();
  const clipboard = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(clipboard, /how would you like to work on this document/i);
  await button(page, 'Copy message').first().waitFor();
});

scenario('the references switch reveals independent reference controls', async (page) => {
  await button(page, 'References').click();
  await page.getByRole('toolbar', { name: 'References toolbar' }).waitFor();
  await button(page, 'Home').click();
  await button(page, 'References').waitFor();
});

scenario('agent chat stays private while its document edit reaches the peer', async (page, room, t) => {
  await startBlank(page);
  const peer = await peerPage(room, t);
  await promptBox(peer).waitFor();
  const line = 'Parallel editors share this line.';
  const prompt = `Add a paragraph reading exactly “${line}”`;
  await promptBox(page).fill(prompt);
  const accepted = page.waitForResponse((response) => response.url().endsWith(`/api/rooms/${room}/jobs`) && response.request().method() === 'POST');
  await button(page, 'Send').click();
  const job = await finishedJob(await accepted, room);
  assert.equal(job.status, 'completed', job.error);
  assert.ok(job.answer);
  await visible(peer, line);
  assert.match(await exportedXml(room), /Parallel editors share this line\./);
  assert.match(await chat(page).innerText(), /Add a paragraph reading exactly/);
  assert.doesNotMatch(await chat(peer).innerText(), /Add a paragraph reading exactly|Parallel editors share this line/);
  await capture(page, 'completed-edit');
});
