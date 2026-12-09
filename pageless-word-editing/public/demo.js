const get = id => document.getElementById(id);
const status = get('status');
const feedback = get('feedback');
const download = get('export');
const upload = get('upload');
const fileInput = get('document-file');
const reset = get('reset');
const wide = get('wide');
const narrow = get('narrow');
const trySelection = get('try-selection');
const demo = document.querySelector('.demo');
const controls = [upload, download, reset, wide, narrow];

let editor;
let sampleReady = false;
let busy = false;
let replacing = false;
let localName = '';

function demoEvent(action, capability = 'document') {
  if (localName || replacing) return;
  window.dispatchEvent(new CustomEvent('superdoc:demo', {
    detail: { example: 'pageless-word-editing', action, capability },
  }));
}
document.querySelector('[data-demo-build]').addEventListener('click', event => {
  if (event.isTrusted) demoEvent('build_opened', 'document');
});

const threadSpace = get('thread-space');
const editorShell = get('editor').parentElement;
const phoneThread = matchMedia('(max-width: 767px), (pointer: coarse) and (orientation: landscape) and (max-width: 950px) and (max-height: 500px)');
let activeThread;
let activeThreadId;
let dismissedThreadId;
let dismissedThreadPress;
let pendingReviewTap;
let previousThreadHeight;
let revealThread = false;
let reviewFrame = 0;
const threadSize = new ResizeObserver(queueThreadVisibility);

function clearPhoneThread(thread) {
  if (!thread?.classList.contains('phone-thread')) return;
  thread.classList.remove('phone-thread', 'phone-thread-short');
  thread.querySelector(':scope > .phone-thread-heading')?.remove();
}

function layoutPhoneThread(thread) {
  const viewport = window.visualViewport;
  const height = viewport?.height ?? innerHeight;
  const top = viewport?.offsetTop ?? 0;
  thread.style.setProperty('--thread-bottom', `${top + height}px`);
  thread.style.setProperty('--thread-height', `${height}px`);
  thread.style.setProperty('--thread-left', `${viewport?.offsetLeft ?? 0}px`);
  thread.style.setProperty('--thread-width', `${viewport?.width ?? innerWidth}px`);
  let heading = thread.querySelector(':scope > .phone-thread-heading');
  if (!heading) {
    heading = document.createElement('header');
    heading.className = 'phone-thread-heading';
    const title = document.createElement('span');
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '×';
    close.addEventListener('click', () => {
      const cancelReply = thread.querySelector(':scope > .reply-expanded .reply-btn-cancel');
      if (cancelReply) {
        const field = thread.querySelector(':scope > .reply-expanded [data-sd-comment-text]');
        field?.blur();
        cancelReply.click();
        close.focus({ preventScroll: true });
        revealThread = true;
        queueThreadVisibility();
        return;
      }

      dismissedThreadId = thread.dataset.commentThreadId;
      thread.setAttribute('data-demo-thread-dismissed', '');
      // Use the native dismissal path. A focused tracked change can recreate its card.
      thread.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      editorShell.focus({ preventScroll: true });
      findOpenThread();
    });
    heading.append(title, close);
    thread.prepend(heading);
  }
  const replying = Boolean(thread.querySelector(':scope > .reply-expanded'));
  const threadTitle = thread.getAttribute('aria-label') === 'Tracked change discussion' ? 'Suggested edit' : 'Comment thread';
  const title = replying ? 'Reply' : threadTitle;
  if (heading.firstChild.textContent !== title) heading.firstChild.textContent = title;
  const closeLabel = replying ? 'Close reply' : 'Close thread';
  if (heading.lastChild.getAttribute('aria-label') !== closeLabel) {
    heading.lastChild.setAttribute('aria-label', closeLabel);
  }
  thread.classList.add('phone-thread');
  thread.classList.toggle('phone-thread-short', height < 340);
  threadSpace.style.height = '0px';

  const typing = thread.contains(document.activeElement) && document.activeElement.matches('[data-sd-comment-text]');
  const keyboardChanged = typing ? previousThreadHeight - height > 48 : height - previousThreadHeight > 48;
  previousThreadHeight = height;
  if (!revealThread && !keyboardChanged) return;
  revealThread = false;
  if (!activeThreadId) return;
  const anchor = [...editorShell.querySelectorAll('[data-comment-ids], [data-track-change-ids]')].find(run =>
    ['data-comment-ids', 'data-track-change-ids'].some(name => run.getAttribute(name)?.includes(activeThreadId)));
  if (!anchor) return;
  const sheetTop = thread.getBoundingClientRect().top;
  const anchorBounds = anchor.getBoundingClientRect();
  if (sheetTop - top > 60 && anchorBounds.bottom > sheetTop - 16) {
    window.scrollBy(0, anchorBounds.bottom - sheetTop + 16);
  }
}

function queueThreadVisibility() {
  if (reviewFrame) cancelAnimationFrame(reviewFrame);
  reviewFrame = requestAnimationFrame(() => {
    const thread = activeThread;
    if (!thread?.isConnected || !thread.getBoundingClientRect().height) {
      threadSpace.style.height = '0px';
      return;
    }
    if (phoneThread.matches) {
      layoutPhoneThread(thread);
      return;
    }
    clearPhoneThread(thread);
    const threadBounds = thread.getBoundingClientRect();
    const reserve = Math.max(0, Math.ceil(threadBounds.bottom - editorShell.getBoundingClientRect().bottom + 12));
    if (threadSpace.style.height !== `${reserve}px`) threadSpace.style.height = `${reserve}px`;

    const field = document.activeElement;
    const focused = thread.contains(field) && field.matches('[data-sd-comment-text]');
    if (!focused && !revealThread) return;
    revealThread = false;
    const viewport = window.visualViewport;
    const top = (viewport?.offsetTop ?? 0) + 8;
    const bottom = (viewport?.offsetTop ?? 0) + (viewport?.height ?? innerHeight) - 14;
    const rect = focused ? field.getBoundingClientRect() : threadBounds;
    const submit = focused ? thread.querySelector('.reply-btn-primary, .send-btn, button[type="submit"]') : null;
    const end = Math.max(rect.bottom, submit?.getBoundingClientRect().bottom ?? 0);
    if (end - rect.top > bottom - top) return;
    const offset = rect.top < top ? rect.top - top : Math.max(0, end - bottom);
    if (offset) window.scrollBy(0, offset);
  });
}

function findOpenThread() {
  const focusThread = document.activeElement?.closest('.comments-dialog');
  const visible = [...demo.querySelectorAll('.comments-dialog')].filter(card => {
    const dismissed = Boolean(dismissedThreadId) && card.dataset.commentThreadId === dismissedThreadId;
    card.toggleAttribute('data-demo-thread-dismissed', dismissed);
    return !dismissed && card.getBoundingClientRect().height > 0 && getComputedStyle(card).visibility !== 'hidden';
  });
  const thread = visible.includes(focusThread) ? focusThread : visible.at(-1);
  const id = thread?.dataset.commentThreadId;
  if (activeThread === thread && activeThreadId === id) {
    if (phoneThread.matches && thread) {
      const label = thread.querySelector('.phone-thread-heading button')?.getAttribute('aria-label');
      const expected = thread.querySelector(':scope > .reply-expanded') ? 'Close reply' : 'Close thread';
      if (label !== expected) queueThreadVisibility();
    }
    return;
  }
  const tap = pendingReviewTap;
  if (!thread && tap && !tap.retried && activeThreadId === tap.id && performance.now() - tap.time < 450) {
    tap.retried = true;
    // Restore the native card if focus dropped it immediately after the tap.
    requestAnimationFrame(() => {
      if (pendingReviewTap !== tap || activeThreadId || dismissedThreadId === tap.id) return;
      editor.ui.trackChanges.setActive(null);
      requestAnimationFrame(() => {
        if (pendingReviewTap === tap && !activeThreadId && dismissedThreadId !== tap.id) {
          editor.ui.trackChanges.setActive(tap.id);
        }
      });
    });
  }
  if (activeThread !== thread) clearPhoneThread(activeThread);
  threadSize.disconnect();
  activeThread = thread;
  activeThreadId = id;
  previousThreadHeight = undefined;
  revealThread = Boolean(thread);
  if (thread) threadSize.observe(thread);
  queueThreadVisibility();
}

const threadMount = new MutationObserver(records => {
  if (records.some(record => record.type === 'childList' || record.target.matches('.comments-dialog'))) findOpenThread();
});
threadMount.observe(get('editor'), {
  subtree: true, childList: true, attributes: true,
  attributeFilter: ['class', 'style', 'hidden', 'data-comment-thread-id'],
});

window.addEventListener('pointerdown', event => {
  pendingReviewTap = undefined;
  if (!dismissedThreadId || event.button !== 0) return;
  dismissedThreadPress = { id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp };
}, { capture: true });

window.addEventListener('pointerup', event => {
  const press = dismissedThreadPress;
  dismissedThreadPress = undefined;
  if (!dismissedThreadId || !press || event.pointerId !== press.id
    || event.timeStamp - press.time > 500 || Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) return;
  const anchor = event.target.closest('[data-comment-ids], [data-track-change-ids]');
  if (!anchor || !editorShell.contains(anchor)) return;
  const id = dismissedThreadId;
  const tracked = anchor.getAttribute('data-track-change-ids')?.includes(id);
  const comment = anchor.getAttribute('data-comment-ids')?.includes(id);
  // Let SuperDoc finish handling the tap before restoring a previously dismissed thread.
  requestAnimationFrame(() => {
    if (dismissedThreadId !== id) return;
    dismissedThreadId = undefined;
    if (tracked) editor.ui.trackChanges.setActive(id);
    if (comment) editor.ui.comments.setActive(id);
    findOpenThread();
  });
}, { capture: true });

editorShell.addEventListener('click', event => {
  if (!phoneThread.matches || !event.isTrusted) return;
  const anchor = event.target.closest('[data-track-change-id]');
  const id = anchor?.getAttribute('data-track-change-id');
  pendingReviewTap = id && dismissedThreadId !== id ? { id, time: performance.now(), retried: false } : undefined;
}, { capture: true });

document.addEventListener('focusin', event => {
  if (event.target.matches('[data-sd-comment-text]')) queueThreadVisibility();
});
window.visualViewport?.addEventListener('resize', queueThreadVisibility);
window.visualViewport?.addEventListener('scroll', queueThreadVisibility);
window.addEventListener('resize', queueThreadVisibility);

function say(message = '') {
  feedback.textContent = message;
  feedback.hidden = !message;
}

function selectWidth(width) {
  demo.dataset.width = width;
  wide.setAttribute('aria-pressed', String(width === 'wide'));
  narrow.setAttribute('aria-pressed', String(width === 'narrow'));
}

wide.addEventListener('click', () => selectWidth('wide'));
narrow.addEventListener('click', () => selectWidth('narrow'));
function openContextMenu() {
  editor.ui.contextMenu.open();
}

function setEnabled(enabled) {
  for (const control of controls) control.disabled = !enabled;
  trySelection.disabled = !enabled || Boolean(localName);
  trySelection.hidden = Boolean(localName);
}

function openFailed() {
  // The replacement command reports the outcome and can recover the mounted file.
  if (replacing) return;
  if (!sampleReady) demoEvent('load_failed');
  status.textContent = 'The editor could not open the sample. Reload to try again.';
  status.hidden = false;
  setEnabled(false);
}

const selectionTools = get('selection-tools');
const documentShell = selectionTools.parentElement;
let selectionCapture;
let stopSelectionTools = [];

function bindSelectionTools(instance) {
  for (const stop of stopSelectionTools) stop();
  selectionCapture = null;
  selectionTools.hidden = true;
  const { selection, viewport } = instance.ui;

  function placeTools() {
    const target = selectionCapture?.selectionTarget ?? selectionCapture?.target;
    const rect = target && viewport.getRect({ target, relativeTo: documentShell }).rect;
    if (!rect) {
      selectionTools.hidden = true;
      return;
    }
    const shell = documentShell.getBoundingClientRect();
    const visualTop = window.visualViewport?.offsetTop ?? 0;
    const visualBottom = visualTop + (window.visualViewport?.height ?? innerHeight);
    const controlsBottom = get('editor').getBoundingClientRect().top;
    const visibleTop = Math.max(0, Math.max(controlsBottom, visualTop) - shell.top);
    const visibleBottom = Math.min(shell.height, visualBottom - shell.top);
    if (rect.bottom < visibleTop || rect.top > visibleBottom) {
      selectionTools.hidden = true;
      return;
    }
    selectionTools.hidden = false;
    const maximumLeft = shell.width - selectionTools.offsetWidth - 8;
    const left = Math.max(8, Math.min(rect.left, maximumLeft));
    const above = rect.top - selectionTools.offsetHeight - 9;
    const top = above >= visibleTop + 4 ? above : rect.bottom + 9;
    selectionTools.style.left = `${left}px`;
    selectionTools.style.top = `${top}px`;
  }

  stopSelectionTools = [
    SuperDocMobile.installMobileTypingAssistance(documentShell),
    ...(navigator.maxTouchPoints > 0 || matchMedia('(pointer: coarse)').matches
      ? [SuperDocMobile.installMobileTextSelection(documentShell, instance, () => get('editor').getBoundingClientRect().top)] : []),
    selection.observe(snapshot => {
      if (snapshot.status !== 'ready') return;
      selectionCapture = snapshot.empty ? null : selection.capture();
      placeTools();
    }),
    viewport.observe(placeTools),
  ];
}

function runSelectionCommand(id) {
  if (!selectionCapture) return;
  const result = editor.ui.commands.execute(id);
  if (result === false || result?.success === false) say('Select the passage again to apply formatting.');
}

trySelection.addEventListener('click', async () => {
  trySelection.disabled = true;
  try {
    const result = await editor.activeEditor.doc.query.match({
      select: { type: 'text', pattern: 'Consultant will provide the following services' },
      limit: 1,
    });
    const target = result.items[0]?.target;
    if (target?.kind !== 'selection') throw new Error('Sample selection unavailable');
    const selected = await editor.ui.selection.applyAndWait(target);
    if (!selected.ok) throw new Error('Sample selection unavailable');
    const geometry = editor.ui.viewport.getRect({ target, relativeTo: documentShell });
    const viewport = window.visualViewport;
    const top = viewport?.offsetTop ?? 0;
    const height = viewport?.height ?? innerHeight;
    const shellTop = documentShell.getBoundingClientRect().top;
    if (geometry.rect && shellTop + geometry.rect.bottom > top + height - 24) {
      window.scrollBy(0, shellTop + geometry.rect.top - top - height * 0.55);
    } else if (!geometry.rect) {
      await editor.ui.viewport.scrollIntoView({ target, behavior: 'instant' });
    }
  } catch {
    say('Select any passage to try the floating toolbar.');
  } finally {
    trySelection.disabled = busy || Boolean(localName);
  }
});

// SD-10045: Keep the selected range until macOS dispatches the native contextmenu event.
if (/^mac/i.test(navigator.userAgentData?.platform ?? navigator.platform)) {
  get('editor').addEventListener('pointerdown', event => {
    if (event.pointerType !== 'mouse' || event.button !== 0 || !event.ctrlKey) return;
    const target = event.target;
    if (!(target instanceof Element) || !target.closest('.superdoc-page') || target.closest('.superdoc-list-marker')) return;
    const selection = editor?.ui.selection.getSnapshot();
    if (selection?.status !== 'ready' || selection.empty) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, { capture: true });
}

selectionTools.addEventListener('mousedown', event => event.preventDefault());
get('selection-bold').addEventListener('click', () => runSelectionCommand('bold'));
get('selection-italic').addEventListener('click', () => runSelectionCommand('italic'));
get('selection-more').addEventListener('click', openContextMenu);

try {
  demoEvent('load_started');
  editor = new SuperDoc({
    selector: '#editor',
    document: './sample.docx',
    documentMode: 'editing',
    user: { name: 'Demo Reviewer', email: 'reviewer@example.com' },
    telemetry: { enabled: false },
    viewOptions: { layout: 'web' },
    ui: {
      toolbar: { container: '#toolbar', responsiveTo: 'container' },
      comments: { layout: 'inline' },
    },
    onReady: ({ superdoc }) => {
      const firstReady = !sampleReady;
      sampleReady = true;
      if (firstReady) demoEvent('ready');
      status.hidden = true;
      bindSelectionTools(superdoc);
      setEnabled(!busy);

      if (firstReady && location.hash === '#build-this') {
        // Give the mounted editor a paint before using the section's new position.
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            if (location.hash === '#build-this') get('build-this').scrollIntoView({ block: 'start' });
          });
        });
      }
    },
    onTrackedChangeBubbleAccept: () => demoEvent('task_succeeded', 'review'),
    onTrackedChangeBubbleReject: () => demoEvent('task_succeeded', 'review'),
    onContentError: openFailed,
    onException: openFailed,
  });
} catch {
  openFailed();
}

function setDocumentOrigin(privateDocument) {
  window.dispatchEvent(new CustomEvent('superdoc:demo-document-origin', {
    detail: privateDocument ? 'visitor_file' : 'builtin_example',
  }));
}

async function replaceDocument(loadSource, name) {
  if (busy) return;
  busy = replacing = true;
  setDocumentOrigin(true);
  dismissedThreadId = undefined;
  setEnabled(false);
  say(name ? 'Opening DOCX…' : 'Resetting the sample…');
  try {
    const result = await editor.replaceDocument(await loadSource());
    if (!result.ok) throw new Error('Document replacement failed');
    localName = name;
    editor.setDocumentMode('editing');
    get('document-name').textContent = name || 'Statement of work';
    get('document-name').title = name;
    get('document-kind').textContent = name ? 'Local DOCX' : 'Sample DOCX';
    demo.scrollIntoView({ block: 'start' });
    say(name ? '' : 'Sample reset.');
  } catch {
    say(name ? 'This DOCX could not be opened. Try another file.' : 'The sample could not be reset. Try again.');
  } finally {
    busy = replacing = false;
    setDocumentOrigin(Boolean(localName));
    setEnabled(true);
  }
}

upload.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  const file = fileInput.files[0];
  fileInput.value = '';
  if (!file || busy) return;
  if (!/\.docx$/i.test(file.name)) {
    say('Choose a .docx file.');
    return;
  }
  void replaceDocument(() => file, file.name.slice(0, -5).trim() || 'Untitled');
});

reset.addEventListener('click', () => replaceDocument(async () => {
  const response = await fetch('./sample.docx');
  if (!response.ok) throw new Error('Sample unavailable');
  return response.blob();
}, ''));

download.addEventListener('click', async () => {
  if (busy) return;
  busy = true;
  setEnabled(false);
  say();
  demoEvent('export_requested');
  try {
    await editor.export({ exportType: ['docx'], exportedName: localName || 'statement-of-work' });
    demoEvent('export_completed');
  } catch {
    demoEvent('export_failed');
    say('The download failed. Try again.');
  } finally {
    busy = false;
    setEnabled(true);
  }
});
