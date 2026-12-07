// Read the live model only when an export asks for it.
(() => {
  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== location.origin ||
        event.data?.channel !== 'colab-extras-pdf-snapshot' || !event.ports[0]) return;
    const port = event.ports[0];
    try {
      const model = window.colab?.global?.notebook?.getNotebookModel?.();
      // Colab's local export mode includes the current outputs even when Drive saving omits them.
      const snapshot = model?.getIpynbJson({inlineEmbeddedOutputs: true, outputs: 2});
      if (!Array.isArray(snapshot?.cells)) throw new Error('The notebook is still loading. Return to Colab and try again.');
      const cells = snapshot.cells;
      let index = 0, text = '', offset = 0;
      port.onmessage = ({data}) => {
        if (data !== 'next') { port.close(); return; }
        try {
          if (index === cells.length) {
            port.postMessage({kind: 'done'});
            port.close();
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
          port.postMessage({kind: 'error', message: 'Colab could not read a notebook cell.'});
          port.close();
        }
      };
      port.postMessage({kind: 'start', title: model.getTitle(), count: cells.length, url: location.href,
        language: snapshot.metadata?.language_info?.name || snapshot.metadata?.kernelspec?.language || ''});
    } catch (error) {
      port.postMessage({kind: 'error', message: error.message});
      port.close();
    }
  });
})();
