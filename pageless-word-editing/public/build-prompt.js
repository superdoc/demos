{
  const dialog = document.getElementById('build-prompt-dialog');
  const prompt = document.getElementById('build-prompt-text');
  const status = document.getElementById('build-prompt-status');

  for (const link of document.querySelectorAll('[data-build-prompt]')) {
    link.addEventListener('click', event => {
      if (typeof dialog.showModal !== 'function' || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      status.textContent = '';
      dialog.showModal();
    });
  }

  document.getElementById('copy-build-prompt').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(prompt.value);
      status.textContent = 'Copied.';
    } catch {
      prompt.focus();
      prompt.select();
      status.textContent = 'Prompt selected. Use your device’s copy command.';
    }
  });
}
