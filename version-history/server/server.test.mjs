import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, open as openFile, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { WebSocket } from 'ws';
import { Doc, Text, Map as YMap, encodeStateAsUpdate, encodeStateVector } from 'yjs';
import { createBackend } from './server.mjs';

test('Railway startup refuses ephemeral storage and data outside its persistent volume', () => {
  for (const mountPath of ['', '/different-volume']) {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('./server.mjs', import.meta.url))], {
      env: { ...process.env, RAILWAY_ENVIRONMENT_ID: 'test', RAILWAY_VOLUME_MOUNT_PATH: mountPath, DATA_DIRECTORY: '/data' },
      encoding: 'utf8', timeout: 10_000,
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Attach a persistent volume/);
  }
});

async function start(directory, options) {
  const backend = createBackend({ dataDirectory: directory, ...options });
  await new Promise((resolve) => backend.server.listen(0, '127.0.0.1', resolve));
  return { ...backend, url: `http://127.0.0.1:${backend.server.address().port}` };
}

async function session(server, room, name, clientId = randomUUID(), headers = {}) {
  return fetch(`${server.url}/api/rooms/${room}/session`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ name, clientId }),
  });
}

const authorization = (session) => ({ Authorization: `Bearer ${session.token}` });

function changesFixture() {
  const doc = new Doc({ gc: false });
  const text = new Text('Initial text');
  doc.getMap('content').set('body', new YMap([['text', text]]));
  let update;
  doc.on('update', (bytes) => { update = bytes; });
  let sequence = 0;
  const checkpoint = (baseVersionId) => ({ revision: `revision-${sequence}`, cursor: `cursor-${sequence}`, lastChangeId: `change-${sequence}`,
    state: Buffer.from(encodeStateAsUpdate(doc)).toString('base64'), stateVector: Buffer.from(encodeStateVector(doc)).toString('base64'),
    at: new Date().toISOString(), baseVersionId });
  const edit = (name, inserted) => {
    const offset = text.length;
    sequence++;
    doc.transact(() => { text.insert(offset, inserted); doc.getMap('meta').set('stamp', sequence); });
    return { id: `change-${sequence}`, seq: sequence, revision: `revision-${sequence}`, origin: 'local', actor: { id: name, name },
      actorType: 'human', cause: 'user', provenance: 'authored', at: { declared: new Date().toISOString(), observed: new Date().toISOString() },
      session: { id: 'session', clientId: doc.clientID }, update: Buffer.from(update).toString('base64'),
      changes: [{ kind: 'text', story: { kind: 'story', storyType: 'body' }, blockId: 'paragraph', range: { start: offset, end: text.length }, inserted, deleted: '' }] };
  };
  return { doc, edit, checkpoint };
}

test('Changes API versions keep attributed intervals, causal checkpoints, and immutable history after restart', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'changes-api-'));
  let server = await start(directory);
  const fixture = changesFixture();
  t.after(async () => { fixture.doc.destroy(); await server.close(); await rm(directory, { recursive: true, force: true }); });
  let owner = await (await session(server, 'changes', 'Saver')).json();
  await initialize(server, 'changes', owner);
  const bytes = await readFile(new URL('../public/document.docx', import.meta.url));
  const upload = (records) => fetch(`${server.url}/api/rooms/changes/changes`, {
    method: 'POST', headers: { ...authorization(owner), 'Content-Type': 'application/json' }, body: JSON.stringify(records),
  });
  const save = (checkpoint, id = randomUUID()) => {
    const form = new FormData(); form.set('document', new Blob([bytes]), 'document.docx'); form.set('checkpoint', JSON.stringify(checkpoint));
    return fetch(`${server.url}/api/rooms/changes/versions`, { method: 'POST', headers: { ...authorization(owner), 'X-Version-Id': id }, body: form });
  };
  const records = (id) => fetch(`${server.url}/api/rooms/changes/versions/${id}/changes`, { headers: authorization(owner) }).then((response) => response.json());
  const first = fixture.edit('Alice', ' first');
  assert.equal((await upload([first, first])).status, 200);
  const firstCheckpoint = fixture.checkpoint(null);
  const saved = await save(firstCheckpoint);
  assert.equal(saved.status, 201);
  const version1 = await saved.json();
  assert.equal(version1.changeCount, 1);
  assert.equal(version1.createdBy.name, 'Saver');
  assert.deepEqual(await records(version1.id), [first]);

  const second = fixture.edit('Bob', ' second');
  const secondCheckpoint = fixture.checkpoint(version1.id);
  const future = fixture.edit('Alice', ' after snapshot');
  assert.equal((await upload([second, future])).status, 200);
  const savedSecond = await save(secondCheckpoint);
  assert.equal(savedSecond.status, 201);
  const version2 = await savedSecond.json();
  assert.deepEqual(await records(version2.id), [second]);
  assert.equal((await save(firstCheckpoint)).status, 409);
  const version3 = await (await save(fixture.checkpoint(version2.id))).json();
  assert.deepEqual(await records(version3.id), [future]);
  assert.deepEqual(await records(version1.id), [first]);
  const snapshot = await readFile(path.join(directory, 'changes', `${version1.id}.yjs`));
  assert.equal(snapshot.toString('base64'), firstCheckpoint.state);

  await server.close(); server = await start(directory);
  owner = await (await session(server, 'changes', 'Reader')).json();
  assert.deepEqual(await records(version2.id), [second]);
  assert.deepEqual(await records(version3.id), [future]);
});

test('Changes API storage rejects duplicate-ID conflicts and inconsistent checkpoint state', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'changes-invalid-'));
  const server = await start(directory); const fixture = changesFixture();
  t.after(async () => { fixture.doc.destroy(); await server.close(); await rm(directory, { recursive: true, force: true }); });
  const owner = await (await session(server, 'invalid', 'Alice')).json();
  await initialize(server, 'invalid', owner);
  const record = fixture.edit('Alice', ' new');
  const upload = (value) => fetch(`${server.url}/api/rooms/invalid/changes`, {
    method: 'POST', headers: { ...authorization(owner), 'Content-Type': 'application/json' }, body: JSON.stringify(value),
  });
  assert.equal((await upload([record])).status, 200);
  const other = fixture.edit('Bob', ' other');
  assert.equal((await upload([{ ...other, id: record.id }])).status, 409);
  assert.equal((await upload([{ ...record, update: 'invalid' }])).status, 400);
  const form = new FormData();
  form.set('document', new Blob([await readFile(new URL('../public/document.docx', import.meta.url))]), 'document.docx');
  form.set('checkpoint', JSON.stringify({ ...fixture.checkpoint(null), stateVector: 'AA==' }));
  const response = await fetch(`${server.url}/api/rooms/invalid/versions`, {
    method: 'POST', headers: { ...authorization(owner), 'X-Version-Id': randomUUID() }, body: form,
  });
  assert.equal(response.status, 400);
});

async function initialize(server, room, owner) {
  const connection = await server.collaboration.openDirectConnection(`sd2/v1/${owner.documentId}`);
  await connection.transact((document) => document.getMap('content').set('body', new YMap([['test', 'persisted']])));
  const response = await fetch(`${server.url}/api/rooms/${room}/ready`, { method: 'POST', headers: authorization(owner) });
  assert.equal(response.status, 200);
  await connection.disconnect();
}

test('an invalid WebSocket frame closes only its own connection', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'version-frame-'));
  const server = await start(directory);
  const socket = net.connect(server.server.address().port, '127.0.0.1');
  t.after(async () => { socket.destroy(); await server.close(); await rm(directory, { recursive: true, force: true }); });
  socket.write(['GET /collaboration HTTP/1.1', 'Host: localhost', 'Connection: Upgrade', 'Upgrade: websocket',
    'Sec-WebSocket-Version: 13', `Sec-WebSocket-Key: ${Buffer.alloc(16).toString('base64')}`, '', ''].join('\r\n'));
  assert.match(String((await once(socket, 'data'))[0]), /^HTTP\/1\.1 101 /);
  const closed = once(socket, 'close');
  socket.on('data', () => {});
  socket.write(Buffer.from([0xff, 0x80, 0, 0, 0, 0]));
  await closed;
  assert.equal((await fetch(`${server.url}/api/health`)).status, 200);
});

test('an undecodable collaboration message closes only its own connection', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'version-message-'));
  const server = await start(directory);
  const owner = await (await session(server, 'message', 'Alice')).json();
  const connection = new WebSocket(`${server.url.replace('http', 'ws')}/collaboration`);
  t.after(async () => { connection.terminate(); await server.close(); await rm(directory, { recursive: true, force: true }); });
  await once(connection, 'open');
  const string = (value) => Buffer.concat([Buffer.from([value.length]), Buffer.from(value)]);
  const name = `sd2/v1/${owner.documentId}`;
  const connected = new Promise((resolve) => { server.collaboration.configuration.extensions.push({ connected: async () => resolve() }); });
  connection.send(Buffer.concat([string(name), Buffer.from([2, 0]), string(owner.token)]));
  await connected;
  const closed = once(connection, 'close');
  // A stateless message whose one-byte text is not valid UTF-8.
  connection.send(Buffer.concat([string(name), Buffer.from([5, 1, 0xff])]));
  assert.equal((await closed)[0], 4403);
  assert.equal((await fetch(`${server.url}/api/health`)).status, 200);
});

test('requests without a session and sessions without edits use no storage', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'version-storage-'));
  const server = await start(directory);
  t.after(async () => { await server.close(); await rm(directory, { recursive: true, force: true }); });
  assert.equal((await fetch(`${server.url}/api/rooms/unknown/versions`)).status, 401);
  assert.equal((await session(server, 'bad', '')).status, 400);
  assert.equal((await session(server, 'opened', 'Alice')).status, 200);
  assert.deepEqual(await readdir(directory), []);
});

async function saveCheckpoint(server, room, owner, fixture) {
  const form = new FormData();
  form.set('document', new Blob([await readFile(new URL('../public/document.docx', import.meta.url))]), 'document.docx');
  form.set('checkpoint', JSON.stringify(fixture.checkpoint(null)));
  const id = randomUUID();
  assert.equal((await fetch(`${server.url}/api/rooms/${room}/versions`, {
    method: 'POST', headers: { ...authorization(owner), 'X-Version-Id': id }, body: form,
  })).status, 201);
  return id;
}

test('snapshot connections need a saved version in a room that is open', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'version-snapshot-'));
  const server = await start(directory);
  const fixture = changesFixture();
  t.after(async () => { fixture.doc.destroy(); await server.close(); await rm(directory, { recursive: true, force: true }); });
  const owner = await (await session(server, 'shared', 'Alice')).json();
  await initialize(server, 'shared', owner);
  const id = await saveCheckpoint(server, 'shared', owner, fixture);
  const opens = (room, snapshot) => new Promise((resolve) => {
    const socket = new WebSocket(`${server.url.replace('http', 'ws')}/collaboration?room=${room}&snapshot=${snapshot}`);
    socket.on('open', () => { socket.close(); resolve(true); });
    socket.on('error', () => resolve(false));
  });
  assert.equal(await opens('shared', id), true);
  assert.equal(await opens('shared', randomUUID()), false);
  assert.equal(await opens('unknown', id), false);
});

// A client left open by a failed test reconnects and keeps the server from closing.
const clients = new Set();
const closeClients = () => { for (const client of clients) client.close(); };

async function connect(server, documentId, token, query = '') {
  const document = new Doc();
  const websocketProvider = new HocuspocusProviderWebsocket({ WebSocketPolyfill: WebSocket,
    url: `${server.url.replace('http', 'ws')}/collaboration${query}` });
  let provider;
  const client = { document, close() {
    if (clients.delete(client)) { provider.destroy(); websocketProvider.destroy(); document.destroy(); }
  } };
  clients.add(client);
  client.result = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('The server did not respond')), 5000);
    const finish = (value) => { clearTimeout(timeout); resolve(value); };
    provider = new HocuspocusProvider({ websocketProvider, name: `sd2/v1/${documentId}`, token, document,
      onSynced: () => finish('synced'), onAuthenticationFailed: () => finish('denied') });
  });
  return client;
}

async function until(condition) {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, `Timed out waiting for ${condition}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('a snapshot server needs a session for its room and lasts until its last viewer leaves', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'version-viewers-'));
  const server = await start(directory);
  const fixture = changesFixture();
  t.after(async () => { closeClients(); fixture.doc.destroy(); await server.close(); await rm(directory, { recursive: true, force: true }); });
  const owner = await (await session(server, 'shared', 'Alice')).json();
  await initialize(server, 'shared', owner);
  const id = await saveCheckpoint(server, 'shared', owner, fixture);
  const view = (token) => connect(server, owner.documentId, token, `?room=shared&snapshot=${id}`);
  const stranger = await (await session(server, 'another', 'Bob')).json();
  const denied = await view(stranger.token);
  assert.equal(denied.result, 'denied');
  denied.close();
  await until(() => server.previews.size === 0);

  const first = await view(owner.token);
  const second = await view(owner.token);
  assert.equal(second.document.getMap('content').get('body').get('text').toString(), 'Initial text');
  const [preview] = server.previews.values();
  assert.equal(preview.connections, 2);
  first.close();
  await until(() => preview.connections === 1);
  assert.deepEqual([...server.previews.values()], [preview]);
  assert.equal(preview.provider.getConnectionsCount(), 1);
  second.close();
  await until(() => server.previews.size === 0);

  const reopened = await view(owner.token);
  assert.equal(reopened.result, 'synced');
  reopened.close();
});

test('the limit on messages without a session does not apply to an editor with one', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'version-editor-'));
  const server = await start(directory);
  t.after(async () => { closeClients(); await server.close(); await rm(directory, { recursive: true, force: true }); });
  const owner = await (await session(server, 'shared', 'Alice')).json();
  const editor = await connect(server, owner.documentId, owner.token);
  const live = server.collaboration.documents.get(`sd2/v1/${owner.documentId}`);
  for (const key of ['first', 'second']) {
    editor.document.getMap('content').set(key, 'x'.repeat(2 * 1024 * 1024));
    await until(() => live.getMap('content').has(key));
  }
  assert.equal(live.getConnectionsCount(), 1);
  editor.close();
});

test('a connection that never presents a session is closed when it sends too much', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'version-unauthenticated-'));
  const server = await start(directory);
  t.after(async () => { await server.close(); await rm(directory, { recursive: true, force: true }); });
  const socket = new WebSocket(`${server.url.replace('http', 'ws')}/collaboration`);
  await once(socket, 'open');
  const closed = once(socket, 'close', { signal: AbortSignal.timeout(5000) });
  const name = Buffer.from('sd2/v1/version-history-shared');
  const message = Buffer.concat([Buffer.from([name.length]), name, Buffer.from([0]), Buffer.alloc(2 * 1024 * 1024)]);
  socket.send(message);
  await closed;
});

test('cleanup deletes rooms nobody uses and keeps the others', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'version-cleanup-'));
  const hour = 60 * 60 * 1000;
  let server = await start(directory, { limits: { roomIdleMs: hour } });
  t.after(async () => { await server.close(); await rm(directory, { recursive: true, force: true }); });
  const age = (room) => utimes(path.join(directory, room), new Date(Date.now() - 2 * hour), new Date(Date.now() - 2 * hour));
  for (const room of ['idle', 'returning', 'connected', 'active']) {
    await initialize(server, room, await (await session(server, room, 'Alice')).json());
  }
  await server.close();
  server = await start(directory, { limits: { roomIdleMs: hour } });
  await mkdir(path.join(directory, 'backups'));
  await writeFile(path.join(directory, 'backups/notes.txt'), 'Not a room');
  await mkdir(path.join(directory, 'never-used'));
  for (const name of ['idle', 'returning', 'connected', 'backups', 'never-used']) await age(name);

  const returning = await (await session(server, 'returning', 'Alice')).json();
  const connection = await server.collaboration.openDirectConnection('sd2/v1/version-history-connected');
  await server.cleanUp();
  await connection.disconnect();
  assert.deepEqual((await readdir(directory)).sort(), ['active', 'backups', 'connected', 'returning']);
  assert.equal(returning.mode, 'join');
  // The same link starts over with an empty room.
  assert.equal((await (await session(server, 'idle', 'Alice')).json()).mode, 'create');
});

test('cleanup keeps an idle room that someone is opening', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'version-opening-'));
  const room = path.join(directory, 'opening');
  const hour = 60 * 60 * 1000;
  const server = await start(directory, { limits: { roomIdleMs: hour } });
  t.after(async () => { await server.close(); await rm(directory, { recursive: true, force: true }); });
  await mkdir(room);
  await writeFile(path.join(room, 'room.json'), JSON.stringify({ ready: true }));
  // Reading a pipe waits for its writer, which keeps the room loading.
  assert.equal(spawnSync('mkfifo', [path.join(room, 'changes.json')]).status, 0);
  const records = await openFile(path.join(room, 'changes.json'), 'r+');
  await utimes(room, new Date(Date.now() - 2 * hour), new Date(Date.now() - 2 * hour));
  const received = once(server.server, 'request');
  const opening = session(server, 'opening', 'Alice');
  await received;
  await new Promise((resolve) => setTimeout(resolve, 100));
  await server.cleanUp();
  await records.write('[]');
  await records.close();
  assert.equal((await opening).status, 200);
  assert.deepEqual((await readdir(room)).sort(), ['changes.json', 'room.json']);
});

test('a failed write leaves no temporary file behind', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'version-failed-write-'));
  const server = await start(directory);
  t.after(async () => { await server.close(); await rm(directory, { recursive: true, force: true }); });
  const owner = await (await session(server, 'room', 'Alice')).json();
  await initialize(server, 'room', owner);
  await mkdir(path.join(directory, 'room/changes.json'));
  const response = await fetch(`${server.url}/api/rooms/room/changes`, { method: 'POST', headers: authorization(owner), body: '[]' });
  assert.equal(response.status, 500);
  assert.deepEqual((await readdir(path.join(directory, 'room'))).filter((name) => name.endsWith('.tmp')), []);
});

test('a room stops accepting versions at its limits and keeps what it has', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'version-limits-'));
  const bytes = await readFile(new URL('../public/document.docx', import.meta.url));
  const server = await start(directory, { limits: { roomVersions: 2, roomBytes: bytes.length * 3.5 } });
  t.after(async () => { await server.close(); await rm(directory, { recursive: true, force: true }); });
  const save = async (room, owner, body) => (await fetch(`${server.url}/api/rooms/${room}/versions`, {
    method: 'POST', headers: { ...authorization(owner), 'X-Version-Id': randomUUID() }, body,
  })).status;
  const open = async (room) => {
    const owner = await (await session(server, room, 'Alice')).json();
    await initialize(server, room, owner);
    return owner;
  };
  const many = await open('many');
  assert.deepEqual([await save('many', many, bytes), await save('many', many, bytes), await save('many', many, bytes)], [201, 201, 507]);
  const large = await open('large');
  assert.deepEqual([await save('large', large, Buffer.concat([bytes, bytes, bytes])), await save('large', large, bytes)], [201, 507]);
  const list = await fetch(`${server.url}/api/rooms/large/versions`, { headers: authorization(large) });
  assert.equal((await list.json()).length, 1);
});

test('new sessions are limited per visitor and per address', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'version-visitors-'));
  const server = await start(directory, { behindProxy: true, limits: { visitorSessions: 2, addressSessions: 4 } });
  t.after(async () => { await server.close(); await rm(directory, { recursive: true, force: true }); });
  const open = async (address, visitor) => (await session(server, randomUUID(), 'Alice', randomUUID(), {
    'X-Real-IP': address, ...(visitor && { 'X-Demo-Visitor-IP': visitor }),
  })).status;
  const gallery = '2001:db8:1::1';
  assert.deepEqual([await open(gallery, '203.0.113.1'), await open(gallery, '203.0.113.1'), await open(gallery, '203.0.113.1')], [200, 200, 429]);
  // The refused session does not use up the limit that other visitors share.
  assert.deepEqual([await open(gallery, '203.0.113.2'), await open(gallery, '203.0.113.2')], [200, 200]);
  assert.equal(await open('2001:db8:1:0:5::2', '203.0.113.3'), 429);
  assert.equal(await open('198.51.100.1'), 200);
  await server.cleanUp();
  assert.equal(await open(gallery, '203.0.113.1'), 200);
});

test('one initializer owns a room; other users join only after initialization', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'version-collab-'));
  const server = await start(directory);
  t.after(async () => { await server.close(); await rm(directory, { recursive: true, force: true }); });
  const alice = await (await session(server, 'shared', 'Alice')).json();
  assert.equal(alice.mode, 'create');
  const waiting = await session(server, 'shared', 'Bob');
  assert.equal(waiting.status, 202);
  const earlySave = await fetch(`${server.url}/api/rooms/shared/versions`, { method: 'POST', headers: authorization(alice) });
  assert.equal(earlySave.status, 409);
  await initialize(server, 'shared', alice);
  const bob = await (await session(server, 'shared', 'Bob')).json();
  assert.equal(bob.mode, 'join');
  assert.equal(bob.documentId, alice.documentId);
});

test('concurrent saves have immutable files, server ordering, authors and idempotent IDs', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'version-api-'));
  const server = await start(directory);
  t.after(async () => { await server.close(); await rm(directory, { recursive: true, force: true }); });
  const alice = await (await session(server, 'shared', 'Alice')).json();
  await initialize(server, 'shared', alice);
  const bob = await (await session(server, 'shared', 'Bob')).json();
  const bytes = await readFile(new URL('../public/document.docx', import.meta.url));
  const aliceId = randomUUID();
  const save = (user, id) => fetch(`${server.url}/api/rooms/shared/versions`, {
    method: 'POST', headers: { ...authorization(user), 'X-Version-Id': id }, body: bytes,
  });
  const responses = await Promise.all([save(alice, aliceId), save(bob, randomUUID())]);
  for (const response of responses) assert.equal(response.status, 201);
  const original = await responses[0].json();
  const retry = await (await save(alice, aliceId)).json();
  assert.deepEqual(retry, original);
  assert.equal((await save(bob, aliceId)).status, 409);
  const list = await (await fetch(`${server.url}/api/rooms/shared/versions`, { headers: authorization(bob) })).json();
  assert.deepEqual(list.map((entry) => entry.number), [2, 1]);
  assert.deepEqual(list.map((entry) => entry.createdBy.name).sort(), ['Alice', 'Bob']);
  const file = await fetch(`${server.url}/api/rooms/shared/versions/${aliceId}/file`, { headers: authorization(bob) });
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
  assert.equal((await fetch(`${server.url}/api/rooms/another/versions`, { headers: authorization(alice) })).status, 401);
  assert.equal((await fetch(`${server.url}/api/rooms/shared/versions`)).status, 401);
});

test('room state and version history survive restarting the backend', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'version-restart-'));
  let server = await start(directory);
  t.after(async () => { await server.close(); await rm(directory, { recursive: true, force: true }); });
  const owner = await (await session(server, 'persisted', 'Alice')).json();
  await initialize(server, 'persisted', owner);
  const id = randomUUID();
  const bytes = await readFile(new URL('../public/document.docx', import.meta.url));
  assert.equal((await fetch(`${server.url}/api/rooms/persisted/versions`, {
    method: 'POST', headers: { ...authorization(owner), 'X-Version-Id': id }, body: bytes,
  })).status, 201);
  await server.close();
  server = await start(directory);
  const user = await (await session(server, 'persisted', 'Bob')).json();
  assert.equal(user.mode, 'join');
  const list = await (await fetch(`${server.url}/api/rooms/persisted/versions`, { headers: authorization(user) })).json();
  assert.equal(list.length, 1);
  assert.equal(list[0].id, id);
  const connection = await server.collaboration.openDirectConnection(`sd2/v1/${user.documentId}`);
  assert.equal(connection.document.getMap('content').get('body').get('test'), 'persisted');
  await connection.disconnect();
});
