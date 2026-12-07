// The requesting notebook supplies the message port. This document can only render the
// snapshot on that connection; it never looks up another tab or notebook.
function connect(event) {
  if (window === window.parent || event.source !== window.parent ||
      event.origin !== 'https://colab.research.google.com' || event.data?.channel !== 'colab-extras-render' ||
      !['pdf', 'html', 'markdown'].includes(event.data.format) || event.ports.length !== 1) return;
  window.removeEventListener('message', connect);
  const [client] = event.ports;
  const {format} = event.data;
  const notebook = document.querySelector('#notebook');
  let count, base, language, chunks = [], rendered = 0, timer;
  function progress(text) { client.postMessage({kind: 'progress', text}); }
  function fail(message) {
    clearTimeout(timer);
    client.postMessage({kind: 'error', message});
    client.close();
  }
  function waitForCell() {
    clearTimeout(timer);
    timer = setTimeout(() => fail('The notebook stopped responding. Try again.'), 60000);
  }
  client.postMessage({kind: 'ready'});
  waitForCell();
  client.onmessage = async ({data}) => {
    try {
      if (data.kind === 'error') { fail(data.message); return; }
      if (data.kind === 'start') {
        count = data.count;
        base = notebookPDF.baseURL(data.url);
        language = /^[a-z0-9_+#.-]{1,40}$/i.test(data.language || '') ? data.language.toLowerCase() : '';
        document.title = String(data.title || 'Notebook').replace(/\.ipynb$/i, '') || 'Notebook';
        document.querySelector('#title').textContent = document.title;
      } else if (data.kind === 'cell') {
        chunks.push(data.chunk);
        if (data.end) {
          const cell = notebookPDF.cell(JSON.parse(chunks.join('')), base, true);
          if (!rendered && cell.firstElementChild?.matches('h1')) {
            const heading = cell.firstElementChild;
            const normalize = text => text.trim().toLowerCase().replace(/[.!?]+$/, '');
            if (normalize(heading.textContent) === normalize(document.title)) {
              document.querySelector('#title').hidden = true;
              heading.classList.add('document-heading');
            }
          }
          notebook.append(cell);
          chunks = [];
          rendered++;
          progress('Preparing cell ' + rendered + ' of ' + count + '…');
        }
      } else if (data.kind === 'done') {
        if (rendered !== count || chunks.length) throw new Error('The notebook export was incomplete. Try again.');
        clearTimeout(timer);
        notebookPDF.linkSections(notebook);
        let blob;
        if (format === 'pdf') {
          await portableNotebook.embedFigures(notebook, progress);
          const {makePDF} = await import('./make-pdf.mjs');
          blob = await makePDF(notebook, progress);
        } else blob = await portableNotebook.prepare(format, notebook, language, progress);
        client.postMessage({kind: 'file', title: document.title, blob, missing: notebook.querySelectorAll('.unavailable').length});
        client.close();
        return;
      }
      waitForCell();
      client.postMessage({kind: 'next'});
    } catch (error) { fail(error.message || 'Could not render the notebook.'); }
  };
}
window.addEventListener('message', connect);
