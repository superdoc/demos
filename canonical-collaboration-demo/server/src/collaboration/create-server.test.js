import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import WebSocket, { WebSocketServer } from 'ws';
import { Doc, encodeStateAsUpdate } from 'yjs';
import { createCollaborationServer } from './create-server.js';

function fixture(authorize) {
  const stored = [];
  const server = createCollaborationServer({
    authorize,
    roomStore: {
      async load() { return null; },
      async store(roomName, state) { stored.push({ roomName, state }); },
    },
  });
  return { server, stored };
}

test('enforces authorization and applies read-only access at the WebSocket gate', async () => {
  const accepted = fixture(async ({ token, documentId }) => token === 'valid' && documentId === 'contract-42'
    ? { userId: 'alice', readOnly: true }
    : null);
  const connection = {};
  assert.deepEqual(await accepted.server.configuration.onAuthenticate({
    token: 'valid', documentName: 'sd2/v1/contract-42', connection,
  }), { userId: 'alice' });
  assert.equal(connection.readOnly, true);
  await assert.rejects(accepted.server.configuration.onAuthenticate({
    token: 'invalid', documentName: 'sd2/v1/contract-42', connection: {},
  }), /Access denied/);
});

test('loads and stores Yjs state through the configured adapter', async () => {
  const source = new Doc();
  source.getText('body').insert(0, 'persisted');
  const update = encodeStateAsUpdate(source);
  const stored = [];
  const server = createCollaborationServer({
    authorize: null,
    roomStore: {
      async load(roomName) { return roomName === 'sd2/v1/contract-42' ? update : null; },
      async store(roomName, state) { stored.push({ roomName, state }); },
    },
  });
  const target = new Doc();
  await server.configuration.onLoadDocument({ documentName: 'sd2/v1/contract-42', document: target });
  assert.equal(target.getText('body').toString(), 'persisted');
  await server.configuration.onStoreDocument({ documentName: 'sd2/v1/contract-42', document: target });
  assert.equal(stored[0].roomName, 'sd2/v1/contract-42');
  assert.ok(stored[0].state instanceof Uint8Array);
});

test('an undecodable message closes only its own connection', async (t) => {
  const { server } = fixture(null);
  const connected = new Promise((resolve) => { server.configuration.extensions.push({ connected: async () => resolve() }); });
  const websocket = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  websocket.on('connection', (socket, request) => server.handleConnection(socket, request));
  await once(websocket, 'listening');
  const connection = new WebSocket(`ws://127.0.0.1:${websocket.address().port}`);
  t.after(async () => { connection.terminate(); await server.destroy(); websocket.close(); });
  await once(connection, 'open');
  const string = (value) => Buffer.concat([Buffer.from([value.length]), Buffer.from(value)]);
  const name = string('sd2/v1/contract-42');
  connection.send(Buffer.concat([name, Buffer.from([2, 0]), string('token')]));
  await connected;
  const closed = once(connection, 'close');
  // A stateless message whose one-byte text is not valid UTF-8.
  connection.send(Buffer.concat([name, Buffer.from([5, 1, 0xff])]));
  assert.equal((await closed)[0], 4403);
});
