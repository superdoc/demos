import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { agentModel, bodyText, openEvalRoom, parseXml, startLiveAgentDemo, text, word } from './live-agent-demo.mjs';

let api;
before(async (t) => {
  api = await startLiveAgentDemo(t);
  t.diagnostic(`Document agent model: ${agentModel}`);
});

function scenario(name, evaluate) {
  test(name, { timeout: 12 * 60_000 }, async (t) => evaluate(await openEvalRoom(t, api)));
}

async function append(room, value) {
  const { paragraph } = await room.native('doc.create.paragraph', { text: value, at: { kind: 'documentEnd' } });
  assert.ok(paragraph?.nodeId, 'Fixture paragraph needs an address');
  return paragraph.nodeId;
}

async function caret(room, blockId, offset) {
  const { node } = await room.native('doc.getNodeById', { id: blockId });
  assert.ok(Array.isArray(node?.paragraph?.inlines), 'Expected the caret paragraph in the document API');
  return { ...room.documentTarget, cursor: { blockId, offset, paragraph: JSON.stringify(node.paragraph.inlines) } };
}

function runStyle(node, name) {
  return word(node, name)[0]?.getAttributeNS(node.namespaceURI, 'val') ?? undefined;
}

function isBold(node) {
  const bold = word(node, 'b')[0];
  return Boolean(bold && !['0', 'false', 'off'].includes(runStyle(node, 'b')));
}

function clauseStyles(xml, clause) {
  return word(xml, 'r').filter((run) => text(run).includes(clause)).map(isBold);
}

scenario('writing on a blank document inserts prose without a captured cursor', async (room) => {
  await room.ask('Write a one-sentence notice that the north entrance will close at noon on Friday.');
  const paragraphs = bodyText((await room.snapshot()).body);
  assert.equal(paragraphs.length, 1);
  assert.match(paragraphs[0], /north entrance/i);
  assert.match(paragraphs[0], /Friday/i);
  assert.match(paragraphs[0], /noon|12\s*(?::00)?\s*p\.?m\.?/i);
  assert.match(paragraphs[0], /clos/i);
});

scenario('cursor insertion supports follow-up formatting, memory, deletion, and restoration', async (room) => {
  const clause = 'The gate shall remain closed until sunrise.';
  const block = `${clause} | LEFT`;
  const original = `${block}RIGHT`;
  const blockId = await append(room, original);
  await room.ask(`Insert this clause here exactly as written: “${clause}”`, {
    documentTarget: await caret(room, blockId, block.length),
  });
  assert.deepEqual(bodyText((await room.snapshot()).body), [`${block}${clause}RIGHT`]);

  await room.ask('Make it bold.');
  const styled = await room.snapshot();
  assert.deepEqual(bodyText(styled.body), [`${block}${clause}RIGHT`]);
  assert.deepEqual(clauseStyles(styled.body, clause), [false, true], 'Only the inserted copy should be bold');

  await room.ask('Remember this clause for later.');
  assert.deepEqual((await room.snapshot()).parts, styled.parts, 'Saving memory must leave the document unchanged');

  await room.ask('Delete it.');
  assert.deepEqual(bodyText((await room.snapshot()).body), [original]);

  await room.ask('Put the clause you saved at the end of the document, keeping its saved formatting.');
  const restored = await room.snapshot();
  assert.deepEqual(bodyText(restored.body), [original, clause]);
  assert.deepEqual(clauseStyles(restored.body, clause), [false, true]);
});

scenario('a request scoped to the highlighted duplicate leaves its twin alone', async (room) => {
  const original = 'Delivery is on Monday.';
  await append(room, original);
  const blockId = await append(room, original);
  await room.ask('Change Monday to Thursday in the selection.', {
    selectedText: original,
    documentTarget: { ...room.documentTarget, selection: { blockId, start: 0, end: original.length } },
  });
  assert.deepEqual(bodyText((await room.snapshot()).body), [original, 'Delivery is on Thursday.']);
});

scenario('reviewing mode records a tracked insertion at the captured caret', async (room) => {
  const original = 'Before. After.';
  const blockId = await append(room, original);
  await room.ask('Insert exactly “Approved. ” here as a suggestion.', {
    isSuggesting: true,
    documentTarget: await caret(room, blockId, 'Before. '.length),
  });
  const { body } = await room.snapshot();
  assert.deepEqual(bodyText(body), ['Before. Approved. After.']);
  assert.match(word(body, 'ins').map(text).join(''), /^Approved\.\s*$/);
});

scenario('chat-only drafts stay off the page until the user asks to insert one', async (room) => {
  const before = await room.snapshot();
  await room.ask('Draft a short welcome notice with “Welcome, visitors!” as the entire notice. Keep it in chat only.');
  const revision = await room.ask('Actually, address the volunteers instead of visitors. Keep it short.');
  assert.match(revision, /welcome,? volunteers/i);
  assert.deepEqual((await room.snapshot()).parts, before.parts);
  await room.ask('Now insert that into the document.');
  const paragraphs = bodyText((await room.snapshot()).body);
  assert.equal(paragraphs.length, 1);
  assert.match(paragraphs[0], /^welcome,? volunteers[!.]?$/i);
});

scenario('a repeated style instruction guides future edits without touching existing text', async (room) => {
  const original = 'A dragon guarded the gate.';
  const addition = 'The dragon returned at dawn.';
  await append(room, original);
  await room.ask('Make every mention of dragon bold and dark green (#008000).');
  const styled = await room.snapshot();
  assert.deepEqual(bodyText(styled.body), [original]);
  assert.deepEqual(word(styled.body, 'r').filter((run) => isBold(run)).map(text), ['dragon']);
  assert.equal(runStyle(word(styled.body, 'r').find(isBold), 'color')?.toUpperCase(), '008000');
  await room.ask('Make sure you do that for every mention of dragon going forward.');
  assert.deepEqual((await room.snapshot()).parts, styled.parts);
  await room.ask(`Append a paragraph that says “${addition}”`);
  const { body } = await room.snapshot();
  assert.deepEqual(bodyText(body), [original, addition]);
  const emphasized = word(body, 'r').filter(isBold);
  assert.deepEqual(emphasized.map(text), ['dragon', 'dragon']);
  assert.deepEqual(emphasized.map((run) => runStyle(run, 'color')?.toUpperCase()), ['008000', '008000']);
});

scenario('attachment comparison reads both sources and leaves the document unchanged', async (room) => {
  await append(room, 'The approved budget is $120.');
  const before = await room.snapshot();
  const attachment = { name: 'proposal.txt', kind: 'file', base64: Buffer.from('The draft budget is $90.').toString('base64') };
  const reply = await room.ask('How does the budget in the attachment compare with the current document? Answer in chat.', { attachment });
  assert.match(reply, /\b90\b/);
  assert.match(reply, /\b120\b/);
  assert.match(reply, /\b(draft|proposal|attachment|attached)\b/i);
  assert.match(reply, /\b(current|approved|open|document)\b/i);
  assert.deepEqual((await room.snapshot()).parts, before.parts);
});

scenario('image prompts distinguish a visual description from embedding the original image', async (room) => {
  const image = {
    name: 'sample.png', kind: 'image',
    base64: 'iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAIAAABt+uBvAAAApElEQVR4nO3QMQ0AIBDAwF8QiWNk4YCVDpdUQHOz9tGj+X4QDxAgQIAAhQMECBAgQOEAAQIECFA4QIAAAQIUDhAgQIAAhQMECBAgQOEAAQIECFA4QIAAAQIUDhAgQIAAhQMECBAgQOEAAQIECFA4QIAAAQIUDhAgQIAAhQMECBAgQOEAAQIECFA4QIAAAQIUDhAgQIAAhQMECBAgQOEAAQIE6GcXyyhaaFjrkaIAAAAASUVORK5CYII=',
  };
  await append(room, 'Figure notes.');
  await room.ask('Add one short sentence at the end of the document describing the color in the attached image.', { attachment: image });
  const described = await room.snapshot();
  const paragraphs = bodyText(described.body);
  assert.equal(paragraphs.length, 2);
  assert.equal(paragraphs[0], 'Figure notes.');
  assert.match(paragraphs[1], /blue/i);
  assert.equal(word(described.body, 'drawing').length, 0);

  await room.ask('Insert the attached image itself at the top of the document.', { attachment: image });
  const embedded = await room.snapshot();
  assert.deepEqual(bodyText(embedded.body), paragraphs);
  assert.equal(word(embedded.body, 'drawing').length, 1);
  const first = word(embedded.body, 'p').find((paragraph) => text(paragraph) || word(paragraph, 'drawing').length);
  assert.equal(word(first, 'drawing').length, 1);
  const media = await Promise.all(embedded.archive.file(/^word\/media\//).map((part) => part.async('base64')));
  assert.ok(media.includes(image.base64), 'The embedded image should retain the supplied bytes');
});

scenario('an existing footer takes a tracked replacement while body text stays put', async (room) => {
  const original = 'Release draft.';
  await append(room, original);
  const section = (await room.native('doc.sections.list', {})).items[0].address;
  const { refId, partPath } = await room.native('doc.headerFooters.parts.create', { kind: 'footer' });
  assert.ok(refId && partPath, 'Fixture needs a footer part');
  await room.native('doc.headerFooters.refs.set', {
    target: { kind: 'headerFooterSlot', section, headerFooterKind: 'footer', variant: 'default' }, refId,
  });
  await room.native('doc.create.paragraph', {
    in: { kind: 'story', storyType: 'headerFooterPart', refId }, at: { kind: 'documentEnd' }, text: original,
  });
  await room.ask('In the footer only, suggest changing “Release draft.” to “Release approved.”', { isSuggesting: true });
  const { archive, body } = await room.snapshot();
  assert.deepEqual(bodyText(body), [original]);
  assert.equal(word(body, 'ins').length, 0);
  const footer = archive.file(partPath);
  assert.ok(footer, 'The exported document should retain its footer part');
  const footerXml = parseXml(await footer.async('string'));
  assert.match(text(footerXml), /Release approved\./);
  assert.match(word(footerXml, 'ins').map(text).join(''), /approved/);
  assert.match(word(footerXml, 'delText').map((node) => node.textContent).join(''), /draft/);
});

scenario('relative table follow-ups grow and remove only the table the agent just inserted', async (room) => {
  await room.native('doc.create.table', { rows: 2, columns: 2, at: { kind: 'documentEnd' } });
  await room.ask('Add a new 3-row, 2-column table at the end of the document. Leave its cells empty.');
  const sizes = ({ body }) => word(body, 'tbl').map((table) => word(table, 'tr').map((row) => word(row, 'tc').length));
  assert.deepEqual(sizes(await room.snapshot()), [[2, 2], [2, 2, 2]]);
  await room.ask('Add one row to it.');
  assert.deepEqual(sizes(await room.snapshot()), [[2, 2], [2, 2, 2, 2]]);
  await room.ask('Remove that table.');
  assert.deepEqual(sizes(await room.snapshot()), [[2, 2]]);
});

scenario('the reusable prompt preserves the document and covers the full source', async (room) => {
  const first = 'The keeper locked the west gate.';
  const last = 'A lantern marked the path to the river.';
  await append(room, first);
  await append(room, last);
  await room.ask('Make only “west gate” bold.');
  const before = await room.snapshot();
  assert.ok(word(before.body, 'r').some((run) => isBold(run) && text(run) === 'west gate'));
  const reply = await room.ask('Create a reusable prompt', { reusablePrompt: true });
  assert.match(reply, /## Rebuild instructions/);
  const [instructions, content] = reply.split('## Document content');
  assert.match(instructions, /bold/i);
  assert.match(instructions, /west gate/i);
  assert.ok(content, 'The prompt should include the source text');
  const source = content.replaceAll('**', '').replaceAll('\\.', '.');
  assert.ok(source.includes(first));
  assert.ok(source.includes(last));
  assert.deepEqual((await room.snapshot()).parts, before.parts);
});
