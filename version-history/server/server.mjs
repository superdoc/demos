import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, stat, statfs, utimes, writeFile } from 'node:fs/promises';
import { BlockList, isIPv6 } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hocuspocus } from '@hocuspocus/server';
import { WebSocketServer } from 'ws';
import { applyUpdate, encodeStateAsUpdate } from 'yjs';
import { intervalRecords, validateCheckpoint, validateRecords } from './change-store.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const docxType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const validId = /^[a-zA-Z0-9_-]{1,80}$/;
const uuid = /^[a-f0-9-]{36}$/i;
const maximumSessions = 10_000;
const maximumUnauthenticatedBytes = 1024 * 1024;
const megabyte = 1024 * 1024;
const minute = 60_000;
const cleanupInterval = 10 * minute;
const defaultLimits = {
  roomIdleMs: 7 * 24 * 60 * minute,
  sessionIdleMs: 24 * 60 * minute,
  roomVersions: 100,
  roomBytes: 250 * megabyte,
  liveDocumentBytes: 32 * megabyte,
  // Saves stop while this much of the disk is still free, so that live
  // documents can keep storing edits.
  reservedBytes: 256 * megabyte,
  // Sessions per cleanup interval. The gallery proxy reaches the server from a
  // few shared addresses, so an address may open more than one visitor can.
  visitorSessions: 60,
  addressSessions: 600,
};
const roomFiles = new Set(['room.json', 'room.yjs', 'versions.json', 'changes.json']);
const loopback = new BlockList();
loopback.addSubnet('127.0.0.0', 8, 'ipv4');
loopback.addAddress('::1', 'ipv6');

async function readJson(file, fallback) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

async function atomicWrite(file, bytes) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, bytes);
    await rename(temporary, file);
  } catch (error) {
    // A full disk would otherwise keep a partial file for every failed write.
    await rm(temporary, { force: true });
    throw error;
  }
}

async function body(request, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('Request too large'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// An IPv6 visitor usually controls a whole /64, so count that as one address.
function network(address) {
  if (!isIPv6(address)) return address;
  const [head, tail = ''] = address.split('::');
  const start = head ? head.split(':') : [];
  const end = tail ? tail.split(':') : [];
  const zeros = Array(Math.max(0, 8 - start.length - end.length)).fill('0');
  return [...start, ...zeros, ...end].slice(0, 4).join(':');
}

// Behind Railway every connection comes from its proxy, which reports the
// caller in X-Real-IP. Elsewhere that header could come from anyone.
export function createBackend({ dataDirectory = path.join(root, 'server/data'), limits: overrides, behindProxy = false } = {}) {
  const limits = { ...defaultLimits, ...overrides };
  const openedSessions = new Map();
  const rooms = new Map();
  const loadingRooms = new Map();
  const sessions = new Map();
  const roomWrites = new Map();
  const previews = new Map();
  const authenticatedRequests = new WeakSet();

  function addSession(session) {
    sessions.set(session.token, session);
    // The map is ordered by last use, so this drops the longest idle session.
    if (sessions.size > maximumSessions) sessions.delete(sessions.keys().next().value);
  }

  function sessionFor(token, roomId) {
    const session = sessions.get(token);
    if (session?.roomId !== roomId) return null;
    sessions.delete(token);
    sessions.set(token, session);
    session.usedAt = Date.now();
    return session;
  }

  function enqueue(id, task) {
    const next = (roomWrites.get(id) ?? Promise.resolve()).catch(() => {}).then(task);
    roomWrites.set(id, next);
    const settled = () => { if (roomWrites.get(id) === next) roomWrites.delete(id); };
    next.then(settled, settled);
    return next;
  }

  function mayOpenSession(request) {
    const address = (behindProxy && request.headers['x-real-ip']) || request.socket.remoteAddress;
    if (loopback.check(address, isIPv6(address) ? 'ipv6' : 'ipv4')) return true;
    // Callers can invent this header, so it only ever narrows the address limit.
    const visitor = request.headers['x-demo-visitor-ip'];
    const counters = [[network(address), limits.addressSessions]];
    if (visitor) counters.push([`${network(address)} ${network(visitor)}`, limits.visitorSessions]);
    // Refused sessions are not counted, so one visitor cannot use up the limit
    // of everyone who shares the address.
    if (counters.some(([key, limit]) => (openedSessions.get(key) ?? 0) >= limit)) return false;
    for (const [key] of counters) openedSessions.set(key, (openedSessions.get(key) ?? 0) + 1);
    return true;
  }

  async function requireSpace(room, incoming) {
    await mkdir(room.directory, { recursive: true });
    const files = await readdir(room.directory);
    const sizes = await Promise.all(files.map(async (name) => (await stat(path.join(room.directory, name))).size));
    if (sizes.reduce((total, size) => total + size, incoming) > limits.roomBytes) {
      throw Object.assign(new Error('This document has reached the storage limit of this demo.'), { status: 507 });
    }
    const disk = await statfs(room.directory);
    const reserved = Math.min(limits.reservedBytes, disk.blocks * disk.bsize / 10);
    if (disk.bavail * disk.bsize - incoming < reserved) {
      throw Object.assign(new Error('This demo is out of storage. Try again later.'), { status: 507 });
    }
  }

  // Loading a room only reads. Its directory is created by the first write, so
  // opening a session costs no storage.
  async function roomFor(id) {
    if (!validId.test(id)) throw Object.assign(new Error('Invalid room ID'), { status: 400 });
    if (rooms.has(id)) {
      const room = rooms.get(id);
      room.usedAt = Date.now();
      return room;
    }
    if (!loadingRooms.has(id)) loadingRooms.set(id, (async () => {
      // The room may be in the middle of being deleted.
      await roomWrites.get(id)?.catch(() => {});
      const directory = path.join(dataDirectory, id);
      const metadata = await readJson(path.join(directory, 'room.json'), { ready: false });
      const versions = await readJson(path.join(directory, 'versions.json'), []);
      const records = await readJson(path.join(directory, 'changes.json'), []);
      const room = { id, directory, documentId: `version-history-${id}`, ready: metadata.ready,
        initializer: null, versions, records, usedAt: Date.now() };
      rooms.set(id, room);
      return room;
    })().finally(() => loadingRooms.delete(id)));
    return loadingRooms.get(id);
  }

  async function writeRoomFile(room, name, bytes) {
    await mkdir(room.directory, { recursive: true });
    await atomicWrite(path.join(room.directory, name), bytes);
  }

  function roomIdFromDocument(name) {
    const match = /^sd2\/v[^/]+\/version-history-([a-zA-Z0-9_-]{1,80})$/.exec(name);
    if (!match) throw new Error('Unknown collaboration document');
    return match[1];
  }

  const isOpen = (id) => [...collaboration.documents.keys()].some((name) => roomIdFromDocument(name) === id);

  // A room's directory changes with every write and is touched when someone
  // opens the room, so its time survives restarts as the last activity.
  async function isIdle(id) {
    const directory = path.join(dataDirectory, id);
    const { mtimeMs } = await stat(directory);
    const files = await readdir(directory);
    // Leave a directory alone when something other than a room is in it.
    if (files.length && !files.some((name) => roomFiles.has(name))) return false;
    const since = Date.now() - limits.roomIdleMs;
    return mtimeMs <= since && !isOpen(id) && !loadingRooms.has(id) && !(rooms.get(id)?.usedAt > since);
  }

  async function cleanUp() {
    openedSessions.clear();
    for (const [token, session] of sessions) {
      if (session.usedAt > Date.now() - limits.sessionIdleMs) break;
      sessions.delete(token);
    }
    for (const [id, room] of rooms) {
      if (!isOpen(id) && room.usedAt <= Date.now() - limits.sessionIdleMs) rooms.delete(id);
    }
    const entries = await readdir(dataDirectory, { withFileTypes: true }).catch((error) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    for (const entry of entries) {
      if (!entry.isDirectory() || !validId.test(entry.name) || !await isIdle(entry.name)) continue;
      await enqueue(entry.name, async () => {
        if (!await isIdle(entry.name)) return;
        rooms.delete(entry.name);
        await rm(path.join(dataDirectory, entry.name), { recursive: true, force: true });
        console.log(`Deleted idle room ${entry.name}`);
      });
    }
  }
  const cleanupTimer = setInterval(() => cleanUp().catch((error) => console.error('Cleanup failed', error)), cleanupInterval);
  cleanupTimer.unref();

  const collaboration = new Hocuspocus({
    quiet: true,
    debounce: 500,
    maxDebounce: 2000,
    async onAuthenticate({ token, documentName, request }) {
      const id = roomIdFromDocument(documentName);
      const session = sessionFor(token, id);
      if (!session) throw new Error('Access denied');
      const room = await roomFor(id);
      if (!room.ready && session.clientId !== room.initializer) throw new Error('Access denied');
      authenticatedRequests.add(request);
      return { userId: session.user.id };
    },
    async onLoadDocument({ documentName, document }) {
      const room = await roomFor(roomIdFromDocument(documentName));
      try { applyUpdate(document, await readFile(path.join(room.directory, 'room.yjs'))); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      return document;
    },
    async onStoreDocument({ documentName, document }) {
      const room = await roomFor(roomIdFromDocument(documentName));
      const bytes = encodeStateAsUpdate(document);
      if (bytes.length > limits.liveDocumentBytes) {
        console.warn(`Did not store ${documentName}: ${bytes.length} bytes`);
        return;
      }
      // Hocuspocus rethrows a failed store, which would end the process.
      await enqueue(room.id, () => writeRoomFile(room, 'room.yjs', bytes))
        .catch((error) => console.error(`Could not store ${documentName}`, error));
    },
  });

  const server = createServer(async (request, response) => {
    const json = (status, value) => {
      response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify(value));
    };
    try {
      const url = new URL(request.url, 'http://localhost');
      if (url.pathname === '/api/health') return json(200, { ok: true });
      const route = /^\/api\/rooms\/([^/]+)\/(session|ready|changes|versions)(?:\/([^/]+)\/(file|changes))?$/.exec(url.pathname);
      if (!route) {
        if (url.pathname.startsWith('/api/')) return json(404, { error: 'Not found' });
        const name = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
        const file = path.resolve(root, 'dist', name);
        if (!file.startsWith(path.join(root, 'dist') + path.sep)) return json(404, { error: 'Not found' });
        const content = await readFile(file);
        const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.docx': docxType, '.png': 'image/png' };
        response.writeHead(200, { 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream' });
        return response.end(content);
      }
      const [, id, action, versionId, resource] = route;
      if (action === 'session' && request.method === 'POST') {
        let input;
        try { input = JSON.parse(await body(request, 4096)); }
        catch { return json(400, { error: 'Invalid session request' }); }
        if (!uuid.test(input.clientId ?? '') || typeof input.name !== 'string' || !input.name.trim()) {
          return json(400, { error: 'A client ID and display name are required' });
        }
        // Reserve exactly one initializer. Other browsers wait for its native
        // collaboration-ready signal; they never race to create the same room.
        const mustWait = (room) => room && !room.ready && room.initializer && room.initializer !== input.clientId;
        // Waiting does not count as a new session, and a refused one loads nothing.
        if (!mustWait(rooms.get(id)) && !mayOpenSession(request)) {
          return json(429, { error: 'Too many new sessions. Wait ten minutes, then try again.' });
        }
        const room = await roomFor(id);
        if (mustWait(room)) return json(202, { status: 'initializing' });
        if (!room.ready) room.initializer = input.clientId;
        else await utimes(room.directory, new Date(), new Date());
        const token = randomUUID();
        const user = { id: input.clientId, name: input.name.trim().slice(0, 80), email: `${input.clientId}@demo.local` };
        const session = { token, roomId: id, clientId: input.clientId, user, usedAt: Date.now() };
        addSession(session);
        return json(200, { roomId: id, documentId: room.documentId, token, user,
          mode: room.ready ? 'join' : 'create' });
      }
      const token = request.headers.authorization?.replace(/^Bearer /, '');
      const session = sessionFor(token, id);
      if (!session) return json(401, { error: 'Invalid room session' });
      const room = await roomFor(id);
      if (action === 'ready' && request.method === 'POST') {
        if (!room.ready) {
          if (room.initializer !== session.clientId) return json(403, { error: 'Not the room initializer' });
          const document = [...collaboration.documents.entries()]
            .find(([name]) => roomIdFromDocument(name) === id)?.[1];
          if (!document || document.getMap('content').size === 0) return json(409, { error: 'Room is not initialized' });
          const bytes = encodeStateAsUpdate(document);
          await enqueue(id, async () => {
            await requireSpace(room, bytes.length);
            await writeRoomFile(room, 'room.yjs', bytes);
            await writeRoomFile(room, 'room.json', JSON.stringify({ ready: true }));
            room.ready = true;
          });
        }
        return json(200, { ready: true });
      }
      if (action === 'changes' && request.method === 'POST') {
        if (!room.ready) return json(409, { error: 'Wait for collaboration to connect before recording changes' });
        const items = validateRecords(JSON.parse(await body(request, 16 * 1024 * 1024)));
        await enqueue(id, async () => {
          const known = new Map(room.records.map((record) => [record.id, record]));
          for (const record of items) {
            const existing = known.get(record.id);
            if (existing && existing.update !== record.update) throw Object.assign(new Error('Change ID conflict'), { status: 409 });
            // Prefer the writing client's attribution over a remote observation.
            if (!existing || (record.provenance === 'authored' && existing.provenance !== 'authored')) known.set(record.id, record);
          }
          const records = [...known.values()];
          await requireSpace(room, Buffer.byteLength(JSON.stringify(items)));
          await writeRoomFile(room, 'changes.json', JSON.stringify(records));
          room.records = records;
        });
        return json(200, { stored: items.length });
      }
      if (action === 'versions' && !versionId && request.method === 'GET') return json(200, room.versions);
      if (action === 'versions' && !versionId && request.method === 'POST') {
        if (!room.ready) return json(409, { error: 'Wait for collaboration to connect before saving' });
        const idempotencyId = request.headers['x-version-id'];
        if (!uuid.test(idempotencyId ?? '')) return json(400, { error: 'A version ID is required' });
        let bytes = await body(request, 64 * 1024 * 1024);
        let checkpoint = null;
        let state = null;
        if (request.headers['content-type']?.startsWith('multipart/form-data')) {
          const form = await new Request('http://localhost/version', {
            method: 'POST', headers: { 'Content-Type': request.headers['content-type'] }, body: bytes,
          }).formData();
          const document = form.get('document');
          if (!document || typeof document === 'string') return json(400, { error: 'Expected a DOCX document' });
          checkpoint = JSON.parse(String(form.get('checkpoint')));
          state = validateCheckpoint(checkpoint);
          bytes = Buffer.from(await document.arrayBuffer());
        }
        if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) return json(400, { error: 'Expected a DOCX file' });
        const version = await enqueue(id, async () => {
          const existing = room.versions.find((item) => item.id === idempotencyId);
          if (existing) {
            if (existing.createdBy.id !== session.user.id) throw Object.assign(new Error('Version ID conflict'), { status: 409 });
            return existing;
          }
          if (checkpoint && checkpoint.baseVersionId !== (room.versions[0]?.id ?? null)) {
            throw Object.assign(new Error('Another user saved a version. Refresh the version list and save again.'), { status: 409 });
          }
          if (room.versions.length >= limits.roomVersions) {
            throw Object.assign(new Error(`This document already has ${limits.roomVersions} versions, the most this demo keeps.`), { status: 507 });
          }
          const records = checkpoint ? intervalRecords(room.records, checkpoint, room.versions[0]) : [];
          const changes = JSON.stringify(records);
          await requireSpace(room, bytes.length + (state?.length ?? 0) + Buffer.byteLength(changes));
          const entry = { id: idempotencyId, number: (room.versions[0]?.number ?? 0) + 1,
            createdAt: new Date().toISOString(), createdBy: session.user, bytes: bytes.length,
            ...(checkpoint ? { revision: checkpoint.revision, cursor: checkpoint.cursor, stateVector: checkpoint.stateVector, changeCount: records.length } : {}) };
          const versions = [entry, ...room.versions];
          await writeRoomFile(room, `${entry.id}.docx`, bytes);
          if (checkpoint) {
            await writeRoomFile(room, `${entry.id}.yjs`, state);
            await writeRoomFile(room, `${entry.id}.changes.json`, changes);
          }
          await writeRoomFile(room, 'versions.json', JSON.stringify(versions));
          room.versions = versions;
          return entry;
        });
        return json(201, version);
      }
      if (action === 'versions' && versionId && request.method === 'GET') {
        if (!room.versions.some((item) => item.id === versionId)) return json(404, { error: 'Version not found' });
        if (resource === 'changes') {
          return json(200, await readJson(path.join(room.directory, `${versionId}.changes.json`), []));
        }
        const bytes = await readFile(path.join(room.directory, `${versionId}.docx`));
        response.writeHead(200, { 'Content-Type': docxType, 'Cache-Control': 'private, max-age=31536000, immutable' });
        return response.end(bytes);
      }
      return json(405, { error: 'Method not allowed' });
    } catch (error) {
      if (!response.headersSent) json(error.status ?? (error instanceof SyntaxError || error instanceof RangeError ? 400 : error.code === 'ENOENT' ? 404 : 500), {
        error: error.status ? error.message : error instanceof SyntaxError || error instanceof RangeError ? 'Invalid request data' : 'Request could not be completed',
      });
    }
  });
  function previewServer(roomId, versionId) {
    // Native shard IDs include the document identity. Keep that identity while
    // isolating each immutable checkpoint in its own read-only server instance.
    const key = `${roomId}:${versionId}`;
    if (!previews.has(key)) {
      const provider = new Hocuspocus({
        quiet: true,
        async onAuthenticate({ token, documentName, connection, request }) {
          const session = sessionFor(token, roomId);
          if (!session || roomIdFromDocument(documentName) !== roomId) throw new Error('Access denied');
          authenticatedRequests.add(request);
          connection.readOnly = true;
          return { userId: session.user.id };
        },
        async onLoadDocument({ document }) {
          const room = await roomFor(roomId);
          applyUpdate(document, await readFile(path.join(room.directory, `${versionId}.yjs`)));
          return document;
        },
      });
      previews.set(key, { provider, connections: 0, async release() {
        if (--this.connections > 0) return;
        previews.delete(key);
        await provider.destroy();
      } });
    }
    return previews.get(key);
  }
  const websocket = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });
  server.on('upgrade', (request, socket, head) => {
    if (!request.url?.startsWith('/collaboration')) return socket.destroy();
    const url = new URL(request.url, 'http://localhost');
    const snapshot = url.searchParams.get('snapshot');
    const roomId = url.searchParams.get('room');
    // A room is loaded only for someone with a session, so an unknown room or
    // version cannot allocate a preview server.
    if (snapshot && !rooms.get(roomId)?.versions.some((version) => version.id === snapshot && version.stateVector)) {
      return socket.destroy();
    }
    websocket.handleUpgrade(request, socket, head, (connection) => {
      // ws closes the connection after a protocol error. Without a listener the
      // error is thrown and ends the process for every room.
      connection.on('error', (error) => console.warn(`Closed a WebSocket connection: ${error.message}`));
      // Hocuspocus closes with the code of whatever error it caught. Node errors
      // have string codes, which ws rejects by throwing where nothing catches it.
      const close = connection.close.bind(connection);
      connection.close = (code, reason) => close(typeof code === 'string' ? 4403 : code, reason);
      // Hocuspocus queues messages until the token is accepted, and each one
      // costs memory beyond its own length.
      let unauthenticatedBytes = 0;
      connection.on('message', (data) => {
        if (authenticatedRequests.has(request)) return;
        unauthenticatedBytes += data.length + 1024;
        if (unauthenticatedBytes > maximumUnauthenticatedBytes) connection.terminate();
      });
      if (!snapshot) return collaboration.handleConnection(connection, request);
      const preview = previewServer(roomId, snapshot);
      preview.connections++;
      connection.once('close', () => preview.release().catch((error) => console.error(error)));
      preview.provider.handleConnection(connection, request);
    });
  });

  return {
    previews,
    server,
    collaboration,
    cleanUp,
    async close() {
      clearInterval(cleanupTimer);
      await collaboration.destroy();
      await Promise.all([...previews.values()].map(({ provider }) => provider.destroy()));
      await Promise.allSettled(roomWrites.values());
      websocket.close();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mountPath = process.env.RAILWAY_VOLUME_MOUNT_PATH;
  const dataDirectory = process.env.DATA_DIRECTORY || mountPath;
  if (process.env.RAILWAY_ENVIRONMENT_ID && (!mountPath || !dataDirectory
    || (path.resolve(dataDirectory) !== path.resolve(mountPath) && !path.resolve(dataDirectory).startsWith(path.resolve(mountPath) + path.sep)))) {
    throw new Error('Attach a persistent volume and set DATA_DIRECTORY inside it before deploying version history to Railway');
  }
  const roomIdleHours = Number(process.env.ROOM_IDLE_HOURS ?? 7 * 24);
  if (!(roomIdleHours > 0)) throw new Error('ROOM_IDLE_HOURS must be a positive number');
  const backend = createBackend({
    dataDirectory,
    limits: { roomIdleMs: roomIdleHours * 60 * minute },
    behindProxy: !!process.env.RAILWAY_ENVIRONMENT_ID,
  });
  const port = Number(process.env.PORT ?? 4191);
  backend.server.listen(port, process.env.HOST ?? '127.0.0.1', () => console.log(`Version history backend: http://127.0.0.1:${port}`));
  let closing = false;
  const close = async () => { if (closing) return; closing = true; await backend.close(); process.exit(0); };
  process.on('SIGINT', close);
  process.on('SIGTERM', close);
}
