(() => {
  const active = new Map();
  const menuSelector = '#download-submenu-menu > ';
  const selector = menuSelector + '[data-colab-extras-export]';
  let selected;
  function captureActivation(event) {
    if (!event.isTrusted) return;
    if (event.type.startsWith('key')) {
      if (event.repeat || !['Enter', ' '].includes(event.key)) return;
      selected = document.querySelector(selector + '.goog-menuitem-highlight');
    } else {
      if (event.button != null && event.button !== 0) return;
      selected = event.target.closest?.(selector);
    }
    if (selected) {
      const row = selected;
      setTimeout(() => { if (selected === row) selected = null; }, 0);
    }
  }
  for (const type of ['mouseup', 'pointerup', 'click', 'touchend', 'keydown', 'keypress', 'keyup']) {
    window.addEventListener(type, captureActivation, true);
  }
  document.addEventListener('colab-extras-export-selected', event => {
    if (!selected || event.target !== selected || !navigator.userActivation.isActive) return;
    const format = selected.dataset.colabExtrasExport;
    selected = null;
    if (['pdf', 'html', 'markdown'].includes(format) && !active.has(format)) start(format);
  });

  // Keep one cancellable circle even when several formats are rendering.
  let progress;
  const sidebarObserver = new MutationObserver(placeProgress);
  function placeProgress() {
    if (!progress) return;
    const pane = document.querySelector('colab-file-browser');
    if (!pane) { progress.element.remove(); return; }
    const toolbar = pane.querySelector('.file-tree-buttons');
    const parent = toolbar || pane;
    if (progress.element.parentElement === parent) return;
    if (toolbar) {
      progress.element.style.cssText = 'align-self:center;margin-inline:6px';
      toolbar.append(progress.element);
    } else {
      // Disconnected runtimes have a Files pane but no file action buttons.
      progress.element.style.cssText = 'align-self:flex-start;margin:6px 12px';
      pane.prepend(progress.element);
    }
  }
  function syncProgress() {
    if (!active.size) {
      sidebarObserver.disconnect();
      progress?.element.remove();
      progress = null;
      return;
    }
    if (!progress) {
      progress = createProgress('Preparing export…', () => {
        for (const job of active.values()) job.finish();
      }, false);
      progress.element.dataset.cfzExportProgress = '';
      sidebarObserver.observe(document.body, {subtree: true, childList: true});
    }
    const jobs = [...active.values()];
    const label = jobs.map(job => job.status).join(' · ');
    const cancelLabel = jobs.length === 1 ? 'Cancel ' + jobs[0].label + ' export' : 'Cancel all notebook exports';
    progress.update(label, null, true, cancelLabel);
    placeProgress();
  }

  // Keep failure details with the command the user can select to retry.
  function setMenuNote(format, message) {
    const row = document.querySelector(menuSelector + '[data-colab-extras-export="' + format + '"]');
    if (!row) return;
    row.querySelector('[data-cfz-export-note]')?.remove();
    row.removeAttribute('aria-description');
    if (!message) return;
    row.setAttribute('aria-description', message);
    const note = document.createElement('small');
    note.dataset.cfzExportNote = '';
    note.setAttribute('aria-hidden', 'true');
    note.style.cssText = 'display:block;white-space:normal;max-width:28em';
    note.textContent = message;
    (row.querySelector('.goog-menuitem-content') || row).append(note);
  }

  function start(format) {
    const label = {pdf: 'PDF', html: 'HTML', markdown: 'Markdown ZIP'}[format];
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    frame.inert = true;
    frame.tabIndex = -1;
    frame.style.cssText = 'position:fixed;left:0;top:0;width:850px;height:900px;opacity:0;pointer-events:none;border:0;z-index:-2147483647';
    const job = {label, status: 'Preparing ' + label + '…', finish};
    setMenuNote(format);
    const {port1, port2} = new MessageChannel();
    const snapshot = new MessageChannel();
    snapshot.port1.onmessage = event => port1.postMessage(event.data);
    let timer;
    function finish(message) {
      if (active.get(format) !== job) return;
      active.delete(format);
      clearTimeout(timer);
      snapshot.port1.postMessage('close');
      snapshot.port1.close();
      snapshot.port2.close();
      port1.close();
      port2.close();
      frame.remove();
      setMenuNote(format, message);
      syncProgress();
    }
    active.set(format, job);
    syncProgress();
    port1.onmessage = ({data}) => {
      if (active.get(format) !== job) return;
      clearTimeout(timer);
      if (data.kind === 'ready') {
        window.postMessage({channel: 'colab-extras-pdf-snapshot'}, location.origin, [snapshot.port2]);
        return;
      }
      if (data.kind === 'next') { snapshot.port1.postMessage('next'); return; }
      if (data.kind === 'progress') {
        job.status = label + ' · ' + data.text;
        syncProgress();
        return;
      }
      if (data.kind === 'error') { finish(label + ' export failed. ' + data.message); return; }
      if (data.kind !== 'file' || !(data.blob instanceof Blob) || !data.blob.size) {
        finish(label + ' export failed. Try downloading again.');
        return;
      }
      const url = URL.createObjectURL(data.blob);
      try {
        const link = document.createElement('a');
        link.href = url;
        const name = String(data.title).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '').slice(0, 120) || 'Notebook';
        link.download = name + '.' + (format === 'markdown' ? 'zip' : format);
        link.click();
        finish(data.missing ? label + ' download started with ' + data.missing +
          ' unavailable item' + (data.missing === 1 ? '.' : 's.') : '');
      } catch {
        finish('Chrome could not start the ' + label + ' download. Try again.');
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      }
    };
    port1.onmessageerror = () => finish('Could not read the export. Try downloading again.');
    try {
      const url = chrome.runtime.getURL('pdf/export.html');
      frame.addEventListener('load', () => {
        if (active.get(format) !== job) return;
        frame.contentWindow.postMessage({channel: 'colab-extras-render', format}, new URL(url).origin, [port2]);
      }, {once: true});
      timer = setTimeout(() => finish('Could not start the export. Refresh the notebook and try again.'), 15000);
      frame.src = url;
      document.body.append(frame);
    } catch {
      finish('Could not start the export. Refresh the notebook and try again.');
    }
  }
})();
