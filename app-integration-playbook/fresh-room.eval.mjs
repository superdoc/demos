import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bodyText, openEvalRoom } from '../canonical-collaboration-demo/tests/live-agent-demo.mjs';

test('a fresh room creates a blank DOCX and reaches the live document agent', { timeout: 180_000 }, async (t) => {
  const api = process.env.AGENT_EVAL_BASE_URL;
  const probe = process.env.AGENT_EVAL_PROBE;
  assert.ok(api && probe, 'Set the evaluator app URL and probe identifier');

  const room = await openEvalRoom(t, api);
  const before = await room.snapshot();
  assert.ok(before.archive.file('[Content_Types].xml'), 'Expected an Open XML document package');
  assert.deepEqual(bodyText(before.body), []);
  t.diagnostic('fresh-room-docx-ready');

  await room.ask(`This is a chat-only check. Reply with READY and leave the document unchanged. Diagnostic identifier: ${probe}.`);
  t.diagnostic('fresh-room-agent-replied');
  assert.deepEqual((await room.snapshot()).parts, before.parts);
});
