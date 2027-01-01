import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { config } from '../src/config';
import { buildApp } from '../src/server';
import { SigningService } from '../src/services/signing';
import type { SignedDocumentResponse } from '../src/types';

const signingService = new SigningService({});

test('signs and verifies a PDF', async (t) => {
  const app = buildApp({ logger: false });
  t.after(() => app.close());
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const timestamp = new Date().toISOString();
  const signed = await app.inject({
    method: 'POST', url: '/v1/sign',
    payload: {
      eventId: 'test', document: { base64: Buffer.from(await pdf.save()).toString('base64') },
      signer: { name: 'Test Signer', email: 'test@example.com' },
      auditTrail: [{ type: 'ready', timestamp }, { type: 'submit', timestamp }],
    },
  });
  assert.equal(signed.statusCode, 200, signed.body);
  const signedDocument = signed.json<SignedDocumentResponse>();
  const signedEnvelope = await signingService.readDocumentEnvelope(Buffer.from(signedDocument.document.base64, 'base64'));
  assert.ok(signedEnvelope);
  assert.match(signedEnvelope.signing_key.version, /^v\d{4}-dev$/);
  assert.equal('public_key' in signedEnvelope.signing_key, false);
  const verification = await app.inject({
    method: 'POST', url: '/v1/verify',
    payload: { document: { base64: signedDocument.document.base64 } },
  });
  assert.equal(verification.statusCode, 200);
  assert.equal(verification.json().valid, true);
  assert.equal(verification.json().signer.email, 'test@example.com');
});

type App = ReturnType<typeof buildApp>;

async function contract(text: string): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText(text, { font: await pdf.embedFont(StandardFonts.Helvetica) });
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}

async function sign(app: App, pdf: Buffer, name: string) {
  const timestamp = new Date().toISOString();
  const response = await app.inject({
    method: 'POST', url: '/v1/sign',
    payload: {
      document: { base64: pdf.toString('base64') },
      signer: { name, email: `${name.toLowerCase()}@example.com` },
      auditTrail: [{ type: 'submit', timestamp }],
    },
  });
  return { status: response.statusCode, pdf: Buffer.from(response.json().document?.base64 ?? '', 'base64') };
}

async function verify(app: App, pdf: Buffer) {
  const response = await app.inject({
    method: 'POST', url: '/v1/verify', payload: { document: { base64: pdf.toString('base64') } },
  });
  assert.equal(response.statusCode, 200, response.body);
  return response.json();
}

// Saves a changed copy the way a PDF editor would, keeping the signing record.
async function edit(pdf: Buffer): Promise<Buffer> {
  const document = await PDFDocument.load(pdf, { updateMetadata: false });
  document.getPage(0).drawText('Pay $1,000,000');
  return Buffer.from(await document.save());
}

test('a signed document fails verification after any change', async (t) => {
  const app = buildApp({ logger: false });
  t.after(() => app.close());
  const { pdf: signed } = await sign(app, await contract('Pay $100'), 'Alice');
  assert.equal((await verify(app, signed)).valid, true);

  const seal = signed.subarray(signed.lastIndexOf('\n%SDSEAL1:'));
  const edited = await edit(signed);
  const flipped = Buffer.from(signed);
  flipped[Math.floor(signed.length / 2)] ^= 1;
  const { pdf: other } = await sign(app, await contract('Pay $5'), 'Bob');
  const altered = {
    edited,
    'edited with the old seal': Buffer.concat([edited, seal]),
    'one byte changed': flipped,
    'content added after the seal': Buffer.concat([signed, Buffer.from('% more\n')]),
    'seal written differently': Buffer.from(signed.toString('latin1').replace(/=+\n$/, '\n'), 'latin1'),
    'seal removed': signed.subarray(0, -seal.length),
    'seal of another document': Buffer.concat([
      signed.subarray(0, -seal.length), other.subarray(other.lastIndexOf('\n%SDSEAL1:')),
    ]),
  };
  for (const [change, pdf] of Object.entries(altered)) {
    const result = await verify(app, pdf);
    assert.equal(result.valid, false, change);
    assert.equal(result.signer ?? null, null, change);
  }
});

test('a second signer can sign only the unchanged document', async (t) => {
  const app = buildApp({ logger: false });
  t.after(() => app.close());
  const { pdf: first } = await sign(app, await contract('Pay $100'), 'Alice');
  const second = await sign(app, first, 'Bob');
  assert.equal(second.status, 200);
  const result = await verify(app, second.pdf);
  assert.equal(result.valid, true);
  assert.equal(result.document.signature_count, 2);
  assert.equal((await PDFDocument.load(second.pdf)).getPageCount(), 2);

  assert.equal((await sign(app, await edit(first), 'Bob')).status, 400);
});

test('only a caller with the API key can make the server fetch a URL', async (t) => {
  const app = buildApp({ logger: false });
  let fetched = 0;
  t.mock.method(globalThis, 'fetch', async () => { fetched++; return new Response(new Uint8Array(await contract('Pay $100'))); });
  t.after(() => { config.apiKey = ''; return app.close(); });
  const post = (url: string, headers = {}) => app.inject({
    method: 'POST', url, headers,
    payload: {
      document: { url: 'http://internal.test/file.pdf' },
      signer: { name: 'Alice', email: 'alice@example.com' },
      auditTrail: [{ type: 'submit', timestamp: new Date().toISOString() }],
    },
  });
  config.apiKey = '';
  assert.equal((await post('/v1/verify')).statusCode, 400);
  assert.equal((await post('/v1/sign')).statusCode, 400);
  config.apiKey = 'key';
  assert.equal((await post('/v1/verify', { authorization: 'Bearer key' })).statusCode, 400);
  assert.equal((await post('/v1/sign')).statusCode, 401);
  assert.equal(fetched, 0);
  assert.equal((await post('/v1/sign', { authorization: 'Bearer key' })).statusCode, 200);
  assert.equal(fetched, 1);
});

test('requires a submit audit event', async (t) => {
  const app = buildApp({ logger: false });
  t.after(() => app.close());
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const response = await app.inject({
    method: 'POST', url: '/v1/sign',
    payload: {
      document: { base64: Buffer.from(await pdf.save()).toString('base64') },
      signer: { name: 'Test Signer', email: 'test@example.com' },
      auditTrail: [{ type: 'ready', timestamp: new Date().toISOString() }],
    },
  });
  assert.equal(response.statusCode, 400);
});

test('reads legacy base64 envelopes stored in PDF metadata', async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const envelope = {
    document: { original_hash: 'legacy-hash' },
    signers: [],
    signatures: [],
  };
  pdf.setSubject(Buffer.from(JSON.stringify(envelope)).toString('base64'));

  assert.deepEqual(await signingService.readDocumentEnvelope(Buffer.from(await pdf.save())), envelope);
});
