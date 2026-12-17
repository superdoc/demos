const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync } = require('node:fs');
const { chromium, devices } = require(process.env.DEMO_PLAYWRIGHT_MODULE || 'playwright');
const demoUrl = process.env.DEMO_BASE_URL || 'http://127.0.0.1:8746/';

async function verifyTouch() {
  mkdirSync('proof', { recursive: true });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ ...devices['Pixel 7'] });
    const demoOrigin = new URL(demoUrl).origin;
    // The built demo must work with only the assets served by its own host.
    await context.route('**/*', route =>
      new URL(route.request().url()).origin === demoOrigin ? route.continue() : route.abort());
    const page = await context.newPage();
    await page.setViewportSize({ width: 320, height: 670 });
    page.setDefaultTimeout(12000);
    await page.goto(demoUrl);
    await page.locator('#export:enabled').waitFor();
    const target = page.locator('.ts-web .superdoc-text-run').filter({ hasText: /^Statement/ }).first();
    const menu = page.getByRole('menu');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    for (const selector of ['#toolbar', '#upload', '#export', '#reset']) {
      const bounds = await page.locator(selector).boundingBox();
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 321, `${selector} falls outside 320px`);
      if (selector !== '#toolbar') assert.ok(bounds.width >= 44 && bounds.height >= 44);
    }

    const bullet = page.locator('.ts-web .superdoc-text-run').filter({ hasText: /^Discovery/ }).first();
    await bullet.click();
    await page.keyboard.press('Home');
    await page.keyboard.insertText('Updated ');
    await page.locator('.ts-web .superdoc-text-run').filter({ hasText: /^Updated/ }).first().waitFor();
    await page.setViewportSize({ width: 393, height: 851 });
    const touch = await page.context().newCDPSession(page);
    await page.evaluate(() => scrollTo(0, 0));
    const titlePoint = await (await page.waitForFunction(() => {
      const run = [...document.querySelectorAll('.ts-web .superdoc-text-run')]
        .find(element => element.textContent.startsWith('Statement'));
      const rect = run?.getBoundingClientRect();
      if (rect && rect.width > 65 && rect.y > 0 && rect.bottom < innerHeight
          && document.elementFromPoint(rect.x + 58, rect.y + 12)?.closest('.superdoc-text-run')) {
        return { x: rect.x + 58, y: rect.y + 12 };
      }
      return false;
    })).jsonValue();
    for (let tap = 0; tap < 2; tap++) {
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [titlePoint],
      });
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
    await page.locator('[data-selection-edge="start"]').waitFor();
    await page.evaluate(() => scrollTo(0, 0));
    await page.getByRole('button', { name: 'Try a sample selection' }).tap();
    const start = page.locator('[data-selection-edge="start"]');
    const end = page.locator('[data-selection-edge="end"]');
    await end.waitFor();
    const selected = page.locator('.ts-web .superdoc-text-run').filter({ hasText: /^Consultant will provide/ }).first();
    await selected.evaluate(element => element.scrollIntoView({ block: 'center' }));
    const point = await (await page.waitForFunction(() => {
      const run = [...document.querySelectorAll('.ts-web .superdoc-text-run')]
        .find(element => element.textContent.startsWith('Consultant will provide'));
      const rect = run?.getBoundingClientRect();
      const hit = rect && document.elementFromPoint(rect.x + 88, rect.y + 8);
      return hit?.closest('.superdoc-text-run') ? { x: Math.round(rect.x + 88), y: Math.round(rect.y + 8) } : false;
    })).jsonValue();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await new Promise(resolve => setTimeout(resolve, 730));
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await menu.waitFor({ timeout: 4000 });
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    const drag = async (handle, pins, dx, dy) => {
      const before = await handle.boundingBox();
      const x = Math.round(before.x + 22);
      const y = Math.round(before.y + pins);
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx, y: y + dy }] });
      await page.waitForFunction(({ edge, before }) => {
        const after = document.querySelector(`[data-selection-edge="${edge}"]`).getBoundingClientRect();
        return Math.abs(after.x - before.x) > 10 || Math.abs(after.y - before.y) > 10;
      }, { edge: await handle.getAttribute('data-selection-edge'), before });
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.locator('[data-mobile-selecting]').waitFor({ state: 'detached' });
      assert.equal(await menu.isVisible(), false);
    };
    await drag(end, 8, -85, 0);
    await drag(start, 36, 36, 0);

    await page.locator('#selection-more').tap();
    await menu.getByRole('menuitem', { name: 'Comment', exact: true }).tap();
    const comment = page.getByRole('combobox', { name: 'Add a comment' });
    await comment.fill('The selected words are the right scope.');
    await page.getByRole('button', { name: 'Comment', exact: true }).last().tap();
    await page.getByText('The selected words are the right scope.', { exact: true }).last().waitFor();

    const redline = page.locator('.ts-web .superdoc-text-run').filter({ hasText: /extend the notice/ }).first();
    await redline.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await redline.tap();
    const thread = page.locator('.comments-dialog:visible').filter({ hasText: 'by mutual agreement' }).first();
    await thread.locator('.phone-thread-heading').waitFor();
    assert.equal(await thread.evaluate(element => getComputedStyle(element).position), 'fixed');
    const threadId = await thread.getAttribute('data-comment-thread-id');
    const replyField = thread.getByRole('combobox', { name: 'Add a comment' });
    await thread.getByRole('button', { name: /Reply or add/ }).tap();
    await replyField.fill('Cancel this draft.');
    await page.setViewportSize({ width: 393, height: 265 });
    await thread.getByRole('button', { name: 'Close reply' }).tap();
    await replyField.waitFor({ state: 'detached' });
    await thread.getByRole('button', { name: 'Close thread' }).waitFor();
    assert.equal(await thread.getAttribute('data-comment-thread-id'), threadId);
    assert.equal(await thread.getByText('Cancel this draft.', { exact: true }).count(), 0);
    await page.setViewportSize({ width: 393, height: 851 });
    await thread.getByRole('button', { name: 'Close thread' }).tap();
    await thread.waitFor({ state: 'hidden' });
    assert.ok(await redline.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      return bounds.top >= visualViewport.offsetTop
        && bounds.bottom <= visualViewport.offsetTop + visualViewport.height;
    }), 'Closing the thread leaves its marked passage on screen');
    await redline.tap();
    await thread.locator('.phone-thread-heading').waitFor();
    for (let index = 1; index <= 3; index++) {
      const replyText = `Reply ${index}. Keep the original notice period while we check how the proposed extension applies to the remainder of the statement of work.`;
      await thread.getByRole('button', { name: /Reply or add/ }).tap();
      await thread.getByRole('combobox', { name: 'Add a comment' }).fill(replyText);
      const submit = thread.getByRole('button', { name: 'Reply', exact: true });
      if (index === 3) {
        await page.setViewportSize({ width: 393, height: 265 });
        await thread.locator('xpath=..').locator('.phone-thread-short').waitFor();
      }
      await page.waitForFunction(() => {
        const sheet = document.querySelector('.phone-thread');
        const button = sheet?.querySelector('.reply-btn-primary');
        if (!button || button.disabled) return false;
        const rect = button.getBoundingClientRect();
        const bottom = visualViewport.offsetTop + visualViewport.height;
        return rect.bottom <= bottom && rect.top >= visualViewport.offsetTop
          && button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      });
      if (index === 3) await page.screenshot({ path: `proof/${process.env.DEMO_CAPTURE_PREFIX || 'local'}-touch-bottom-thread.png` });
      await submit.tap();
      await thread.getByText(replyText, { exact: true }).waitFor();
    }
    await page.setViewportSize({ width: 851, height: 393 });
    await page.waitForFunction(() => {
      const sheet = document.querySelector('.phone-thread');
      const close = sheet?.querySelector('.phone-thread-heading button');
      if (!close) return false;
      const rect = close.getBoundingClientRect();
      return Math.abs(sheet.getBoundingClientRect().bottom - (visualViewport.offsetTop + visualViewport.height)) < 2
        && close.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    });
    await thread.getByRole('button', { name: 'Close thread' }).tap();
    await thread.waitFor({ state: 'hidden', timeout: 6000 });
    assert.equal(await page.locator('.document-shell').evaluate(element => element === document.activeElement), true);
    await redline.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await redline.tap();
    await thread.getByText(/^Reply 3\./).waitFor();
    await thread.getByRole('button', { name: 'Close thread' }).tap();
    await thread.waitFor({ state: 'hidden', timeout: 6000 });

    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#export').tap()]);
    const file = await download.path();
    const body = execFileSync('unzip', ['-p', file, 'word/document.xml'], { encoding: 'utf8' });
    const threads = execFileSync('unzip', ['-p', file, 'word/comments.xml'], { encoding: 'utf8' });
    const scope = body.split('\n').find(paragraph => paragraph.replace(/<[^>]*>/g, '').includes('will provide the following services'));
    assert.match(scope, />[A-Za-z]{1,9}<\/w:t><\/w:r><w:commentRangeStart/);
    const commented = scope.match(/<w:commentRangeStart[^>]*>(.*?)<w:commentRangeEnd/)?.[1];
    assert.match(commented, /will provide/);
    assert.doesNotMatch(commented, /services/);
    assert.match(scope.split('<w:commentRangeEnd')[1], /services/);
    assert.match(threads, /The selected words are the right scope/);
    assert.match(threads, /Reply 3/);
    console.log('PASS touch menu, both selection handles, long-press, anchored comment, three replies on the bottom redline, and two-step close and reopening');

    await page.setViewportSize({ width: 393, height: 851 });
    await page.reload();
    await page.locator('#export:enabled').waitFor();
    const run = pattern => page.locator('.ts-web .superdoc-text-run').filter({ hasText: pattern }).first();
    for (const [anchor, action, removed] of [
      [/September 19/, 'Accept change', /September 12/],
      [/extend the notice/, 'Reject change', /extend the notice/],
    ]) {
      const passage = run(anchor);
      await passage.evaluate(async element => {
        element.scrollIntoView({ block: 'center', behavior: 'instant' });
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      await passage.tap();
      const decision = page.locator('.phone-thread:visible').filter({ hasText: anchor })
        .getByRole('button', { name: action, exact: true });
      await decision.waitFor();
      await decision.scrollIntoViewIfNeeded();
      const position = await decision.evaluate(async button => {
        let previous;
        let frames = 0;
        for (let frame = 0; frame < 120; frame += 1) {
          await new Promise(requestAnimationFrame);
          const rect = button.getBoundingClientRect();
          const x = rect.x + rect.width / 2;
          const y = rect.y + rect.height / 2;
          const current = `${x},${y},${scrollY}`;
          frames = current === previous && button.contains(document.elementFromPoint(x, y)) ? frames + 1 : 0;
          if (frames === 4) return { x, y };
          previous = current;
        }
        throw new Error('Review decision did not settle in the touch viewport');
      });
      await page.touchscreen.tap(position.x, position.y);
      await run(removed).waitFor({ state: 'detached' });
    }
    console.log('PASS tracked changes can be accepted and rejected with touch');

    await page.setViewportSize({ width: 320, height: 670 });
    const sample = await page.request.get(new URL('sample.docx', page.url()).href);
    assert.ok(sample.ok());
    const uploadText = 'Local upload round trip';
    const localDocx = execFileSync('python3', ['-c', `
import io, sys, zipfile
source = zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))
output = io.BytesIO()
with zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED) as target:
    for member in source.infolist():
        content = source.read(member)
        if member.filename == 'word/document.xml':
            content = content.replace(b'Statement of Work', b'Local upload round trip', 1)
        target.writestr(member.filename, content)
sys.stdout.buffer.write(output.getvalue())
`], { input: await sample.body() });
    const documentRequests = [];
    page.on('request', request => {
      if (!['GET', 'HEAD'].includes(request.method())) documentRequests.push(request);
    });
    const chooseFile = async (name, buffer) => {
      const [picker] = await Promise.all([
        page.waitForEvent('filechooser'),
        page.getByRole('button', { name: 'Upload DOCX' }).tap(),
      ]);
      await picker.setFiles({ name, mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer });
    };
    await chooseFile('Local-review.DOCX', localDocx);
    const editorText = value => page.locator('.ts-web').getByText(value, { exact: true }).first();
    await page.getByText('Local DOCX', { exact: true }).waitFor();
    await editorText(uploadText).waitFor();
    assert.equal(await page.locator('#document-name').textContent(), 'Local-review');
    assert.equal(await page.locator('#try-selection').isVisible(), false);
    await chooseFile('Wrong.txt', Buffer.from('not a DOCX'));
    await page.getByText('Choose a .docx file.', { exact: true }).waitFor();
    await chooseFile('Broken.docx', Buffer.from('not a ZIP'));
    await page.getByText('This DOCX could not be opened. Try another file.', { exact: true }).waitFor();
    await editorText(uploadText).waitFor();
    await editorText(uploadText).tap();
    await page.keyboard.press('Home');
    await page.keyboard.insertText('Edited locally. ');
    await page.locator('.ts-web').getByText(/Edited locally\./).first().waitFor();
    const [localExport] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Download DOCX' }).tap(),
    ]);
    assert.equal(localExport.suggestedFilename(), 'Local-review.docx');
    const exported = execFileSync('unzip', ['-p', await localExport.path(), 'word/document.xml'], { encoding: 'utf8' });
    assert.match(exported, /Local upload round trip/);
    assert.match(exported, /Edited locally\./);
    await page.getByRole('button', { name: 'Reset sample' }).tap();
    await page.getByText('Sample DOCX', { exact: true }).waitFor();
    await editorText('Statement of Work').waitFor();
    assert.equal(await page.locator('#try-selection').isVisible(), true);
    assert.equal(documentRequests.length, 0, 'Opening or exporting a local DOCX must not upload it');
    console.log('PASS local DOCX file picker and round trip, invalid-file recovery, and sample reset');

    const buildPage = await context.newPage();
    await buildPage.setViewportSize({ width: 393, height: 670 });
    await buildPage.addInitScript(() => {
      // Verify the jump without relying on the browser to preserve scroll across layout changes.
      document.addEventListener('DOMContentLoaded', () => {
        document.documentElement.style.overflowAnchor = 'none';
      }, { once: true });
    });
    const { promise: sampleHeld, resolve: releaseSample } = Promise.withResolvers();
    await buildPage.route('**/sample.docx', async route => {
      await sampleHeld;
      await route.continue();
    });
    const buildUrl = new URL(demoUrl);
    buildUrl.hash = 'build-this';
    await buildPage.goto(buildUrl.href, { waitUntil: 'domcontentloaded' });
    const buildHeadingAtTop = () => {
      const { top } = document.querySelector('#build-this h2').getBoundingClientRect();
      return top >= 0 && top < 100;
    };
    await buildPage.waitForFunction(buildHeadingAtTop, null, { timeout: 5000 });
    releaseSample();
    await buildPage.locator('#export:enabled').waitFor();
    await buildPage.waitForFunction(buildHeadingAtTop, null, { timeout: 5000 });
    console.log('PASS Build this stays in view after the delayed sample opens');
  } finally {
    await browser.close();
  }
}
verifyTouch().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
