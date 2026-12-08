import { createAgentToolkit, SuperDocClient } from '@superdoc/sdk';
import { config } from './config.js';
import { logEvent } from './logging.js';
import { ReferenceDocument as Document, createReferenceToolkit, openReferenceDocument } from './reference-integration/index.js';

export { Document };

export class DocumentService {
  #client;
  #toolkit;
  #documents = new Map();

  async initialize() {
    this.#client = new SuperDocClient({
      runtime: 'v2',
      startupTimeoutMs: 20_000,
      watchdogTimeoutMs: 180_000,
      defaultChangeMode: 'direct',
      user: { name: 'Document service', email: 'document-service@demo.local' },
    });
    await this.#client.connect();
    this.#toolkit = await createAgentToolkit({ provider: 'openai', preset: 'full' });
    logEvent('document-service', 'service.ready');
  }

  getToolkit() {
    return createReferenceToolkit(this.#toolkit);
  }

  async open({ id, filename, path, collaboration, collaborationAuth }) {
    if (this.#documents.has(id)) throw new Error(`Document is already open: ${id}`);
    const document = await openReferenceDocument({
      client: this.#client, toolkit: this.#toolkit, id, filename, path, collaboration, collaborationAuth, logEvent,
      onClose: (documentId) => this.#documents.delete(documentId),
    });
    this.#documents.set(id, document);
    logEvent('document-service', 'document.opened', { documentId: id, documents: this.#documents.size });
    return document;
  }

  openAgentHandle({ document, name, url, token }) {
    const userId = `demo-agent-${encodeURIComponent(name)}`;
    return this.#client.open({
      doc: document.path,
      userName: name,
      userEmail: `${userId.toLowerCase()}@demo.local`,
      userId,
      collaboration: {
        providerType: 'hocuspocus', url, documentId: document.id, roomMode: 'join', syncTimeoutMs: 90_000,
        presence: config.collaborationAgentPresence === 'on' ? { name, userId, color: '#8B5CF6' } : false,
      },
    }, { timeoutMs: 150_000, collaborationAuth: { type: 'token', token } });
  }

  async close() {
    await Promise.all([...this.#documents.values()].map((document) => document.close().catch(() => {})));
    await this.#client?.dispose().catch(() => {});
    logEvent('document-service', 'service.stopped');
  }
}
