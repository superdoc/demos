import { readFile } from 'node:fs/promises';

export async function renderBuildPrompt(source = new URL('./public/build-prompt.md', import.meta.url)) {
  const prompt = (await readFile(source, 'utf8')).trimEnd()
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

  return `<dialog id="build-prompt-dialog" class="prompt-dialog" aria-labelledby="build-prompt-title">
    <form method="dialog" class="prompt-heading">
      <h2 id="build-prompt-title">Build prompt</h2>
      <button type="submit">Close</button>
    </form>
    <textarea id="build-prompt-text" aria-label="Build prompt text" readonly rows="10">${prompt}</textarea>
    <div class="prompt-actions">
      <button type="button" id="copy-build-prompt" autofocus>Copy prompt</button>
      <span id="build-prompt-status" role="status"></span>
    </div>
  </dialog>`;
}
