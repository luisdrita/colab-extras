// Read the live model only when an export asks for it.
(() => {
  const delays = [100, 250, 500, 1000, 1500];
  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== location.origin ||
        event.data?.channel !== 'colab-extras-pdf-snapshot' || !event.ports[0]) return;
    const port = event.ports[0];
    const path = location.pathname + location.search;
    let notebook, timer, closed = false, attempts = 0;
    function close(message) {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      if (message) port.postMessage({kind: 'error', message});
      port.close();
    }
    // A renderer can be cancelled or replaced while waiting for Colab.
    port.onmessage = () => close();

    function read() {
      if (closed) return;
      try {
        const current = window.colab?.global?.notebook;
        if (path !== location.pathname + location.search || (notebook && current && current !== notebook)) {
          close('The notebook changed. Start the export again.');
          return;
        }
        notebook ??= current;
        const model = current?.getNotebookModel?.();
        // Keep the same local export settings on every attempt. Never fall
        // back to a Drive copy or a notebook without its current outputs.
        const snapshot = model?.getIpynbJson({inlineEmbeddedOutputs: true, outputs: 2});
        if (!Array.isArray(snapshot?.cells)) throw new Error('The notebook is still loading. Return to Colab and try again.');
        const title = model.getTitle();
        const language = snapshot.metadata?.language_info?.name || snapshot.metadata?.kernelspec?.language || '';
        // Freeze the list before sending the count. Colab can replace rows
        // between the asynchronous requests for consecutive cells.
        const cells = snapshot.cells.slice();
        port.postMessage({kind: 'start', title, count: cells.length, url: location.href, language});
        sendCells(cells);
      } catch (error) {
        // Retry only before handing any part of the notebook to the renderer.
        if (attempts < delays.length) timer = setTimeout(read, delays[attempts++]);
        else close(error?.message || 'Colab could not read this notebook. Try again.');
      }
    }

    function sendCells(cells) {
      let index = 0, text = '', offset = 0;
      port.onmessage = ({data}) => {
        if (data !== 'next') { close(); return; }
        try {
          if (index === cells.length) {
            port.postMessage({kind: 'done'});
            close();
            return;
          }
          if (!offset) text = JSON.stringify(cells[index]);
          // Chrome extension messages have a size limit. A single image can exceed it.
          const chunk = text.slice(offset, offset + 256 * 1024);
          offset += chunk.length;
          const end = offset === text.length;
          if (end) { index++; offset = 0; text = ''; }
          port.postMessage({kind: 'cell', chunk, end});
        } catch {
          close('Colab could not read a notebook cell.');
        }
      };
    }
    read();
  });
})();
