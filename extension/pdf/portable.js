const portableNotebook = (() => {
  function dataURL(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }
  async function checkedFetch(url, options) {
    const response = await fetch(url, options);
    if (!response.ok) throw new Error('Could not read an export resource.');
    return response;
  }
  // Rasterize vector images in an image context. The standalone figure remains inert
  // if a reader opens it directly from the Markdown ZIP.
  async function png(blob) {
    const src = URL.createObjectURL(blob);
    try {
      const image = new Image();
      image.src = src;
      await image.decode();
      const {naturalWidth: w, naturalHeight: h} = image;
      if (!w || !h) throw new Error('Empty image');
      const scale = Math.min(2, 8192 / w, 8192 / h, Math.sqrt(16000000 / (w * h)));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
      const result = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      if (!result) throw new Error('Image conversion failed');
      return result;
    } finally { URL.revokeObjectURL(src); }
  }
  async function figure(src) {
    const response = await checkedFetch(src, {credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(15000)});
    let blob = await response.blob();
    const header = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
    const bytes = String.fromCharCode(...header);
    let ext;
    if (bytes.startsWith('\x89PNG\r\n\x1a\n')) ext = 'png';
    else if (bytes.startsWith('\xff\xd8\xff')) ext = 'jpeg';
    else if (/^GIF8[79]a/.test(bytes)) ext = 'gif';
    else if (bytes.startsWith('RIFF') && bytes.slice(8, 12) === 'WEBP') ext = 'webp';
    else if (bytes.slice(4, 8) === 'ftyp' && /avif|avis/.test(bytes)) ext = 'avif';
    else {
      blob = await png(blob);
      ext = 'png';
    }
    return {blob: blob.slice(0, blob.size, 'image/' + ext), ext};
  }
  async function embedFigures(notebook, progress) {
    const images = [...notebook.querySelectorAll('img')], sources = new Map(), files = new Map();
    let cursor = 0, completed = 0;
    async function process() {
      while (cursor < images.length) {
        const index = cursor++, img = images[index];
        const src = img.dataset.exportSrc || img.src;
        delete img.dataset.exportSrc;
        try {
          if (!sources.has(src)) sources.set(src, figure(src));
          const {blob, ext} = await sources.get(src);
          const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())), b => b.toString(16).padStart(2, '0')).join('');
          let asset = files.get(hash);
          if (!asset) {
            asset = {blob, ext, index: Infinity, url: URL.createObjectURL(blob)};
            files.set(hash, asset);
          }
          img.src = asset.url;
          await img.decode();
          // Only decoded figures have references in the finished notebook.
          asset.index = Math.min(index, asset.index);
        } catch {
          const missing = document.createElement('span');
          missing.className = 'unavailable';
          missing.textContent = img.alt ? 'Image unavailable (' + img.alt + ')' : 'Image unavailable';
          img.replaceWith(missing);
        }
        progress('Preparing figure ' + (++completed) + ' of ' + images.length + '…');
      }
    }
    await Promise.all(Array.from({length: Math.min(4, images.length)}, process));
    return [...files.values()].filter(asset => Number.isFinite(asset.index)).sort((a,b) => a.index - b.index).map((asset, i) => ({
      ...asset, path: 'figures/figure-' + String(i + 1).padStart(3, '0') + '.' + asset.ext
    }));
  }
  async function stylesheet(hasMath) {
    const css = await (await checkedFetch('notebook.css')).text();
    if (!hasMath) return css;
    let math = await (await checkedFetch('vendor/katex.css')).text();
    const paths = [...new Set([...math.matchAll(/url\((fonts\/[^)]+\.woff2)\)/g)].map(match => match[1]))];
    for (const path of paths) {
      const font = await (await checkedFetch('vendor/' + path)).blob();
      math = math.replaceAll('url(' + path + ')', 'url(' + await dataURL(font) + ')');
    }
    const notices = await (await checkedFetch('vendor/LICENSES.txt')).text();
    const licenses = notices.match(/(?:katex [^\n]+ — LICENSE|KaTeX fonts)\nThe MIT License[^]*?THE SOFTWARE\./g) || [];
    return css + '\n' + math + '\n/* ' + licenses.join('\n\n') + ' */';
  }
  function foldCode(notebook) {
    for (const pre of notebook.querySelectorAll('.code-cell > pre.input')) {
      const details = document.createElement('details'), summary = document.createElement('summary');
      details.className = 'code-fold'; summary.textContent = 'Code';
      pre.replaceWith(details); details.append(summary, pre);
    }
  }
  async function html(notebook, assets) {
    const copy = notebook.cloneNode(true);
    const local = new Map(await Promise.all(assets.map(async asset => [asset.url, await dataURL(asset.blob)])));
    for (const img of copy.querySelectorAll('img')) img.src = local.get(img.src);
    foldCode(copy);
    const doc = document.implementation.createHTMLDocument(document.title);
    doc.documentElement.lang = 'en';
    doc.head.innerHTML = '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer">';
    const policy = doc.createElement('meta');
    policy.httpEquiv = 'Content-Security-Policy';
    policy.content = "default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
    doc.head.append(policy);
    doc.title = document.title;
    const style = doc.createElement('style');
    style.textContent = await stylesheet(Boolean(copy.querySelector('.katex')));
    doc.head.append(style);
    doc.body.className = 'ready';
    doc.body.append(copy);
    return new Blob(['<!doctype html>\n', doc.documentElement.outerHTML], {type: 'text/html;charset=utf-8'});
  }
  function fenced(text, language = '') {
    const runs = text.match(/\x60+/g) || [];
    const delimiter = '\x60'.repeat(runs.reduce((length, run) => Math.max(length, run.length + 1), 3));
    return '\n\n' + delimiter + language + '\n' + text.replace(/\n$/, '') + '\n' + delimiter + '\n\n';
  }
  function markdown(notebook, assets, language) {
    // Relative archive paths belong to the downloaded README. Keep them out of the live page's loader.
    const copy = document.implementation.createHTMLDocument('').importNode(notebook, true);
    for (const hidden of copy.querySelectorAll('[hidden]')) hidden.remove();
    const paths = new Map(assets.map(asset => [asset.url, asset.path]));
    for (const img of copy.querySelectorAll('img')) img.setAttribute('src', paths.get(img.src));
    // Turndown removes empty inline tags. Give each target a temporary label
    // so it survives until the anchor rule writes the empty HTML anchor.
    const targets = new Set([...copy.querySelectorAll('a[href^="#"]')].map(a => decodeURIComponent(a.getAttribute('href').slice(1))));
    for (const node of copy.querySelectorAll('[id]')) {
      if (!targets.has(node.id)) continue;
      const anchor = document.createElement('a');
      anchor.id = node.id;
      anchor.textContent = node.id;
      node.removeAttribute('id');
      node.before(anchor);
    }
    const converter = new TurndownService({headingStyle: 'atx', bulletListMarker: '-', codeBlockStyle: 'fenced', preformattedCode: true,
      blankReplacement: (content, node) => node.matches?.('a[id]') ? node.outerHTML : node.isBlock ? '\n\n' : ''});
    converter.use(turndownPluginGfm.gfm);
    const escape = converter.escape.bind(converter);
    converter.escape = text => escape(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;');
    converter.addRule('anchor-target', {
      filter: node => node.matches('a[id]:not([href])') && targets.has(node.id),
      replacement: (_, node) => node.cloneNode(false).outerHTML + '\n\n'
    });
    converter.addRule('code-or-output', {
      filter: 'pre',
      replacement: (_, node) => {
        const codeLanguage = node.querySelector('code')?.className.match(/^language-(.+)$/)?.[1] || '';
        return fenced(node.textContent, node.matches('.code-cell > pre.input') ? language : codeLanguage);
      }
    });
    converter.addRule('formula', {
      filter: node => node.classList.contains('katex') || node.classList.contains('katex-display'),
      replacement: (_, node) => {
        const tex = node.querySelector('annotation')?.textContent || node.textContent;
        return node.classList.contains('katex-display') ? '\n\n$$\n' + tex + '\n$$\n\n' : '$' + tex + '$';
      }
    });
    converter.addRule('local-figure', {
      filter: 'img',
      replacement: (_, node) => '![' + node.alt.replace(/[\\[\]]/g, '\\$&').replace(/\s+/g, ' ') + '](' + node.getAttribute('src') + ')'
    });
    return converter.turndown(copy).trimEnd() + '\n';
  }
  async function zip(readme, assets) {
    const worker = new Worker('zip-worker.js');
    try {
      return await new Promise((resolve, reject) => {
        worker.onmessage = ({data}) => data.error ? reject(new Error(data.error)) : resolve(data.blob);
        worker.onerror = () => reject(new Error('Could not create the Markdown ZIP.'));
        worker.postMessage({readme, files: assets.map(({path, blob}) => ({path, blob}))});
      });
    } finally { worker.terminate(); }
  }
  async function prepare(format, notebook, language, progress) {
    const assets = await embedFigures(notebook, progress);
    progress(format === 'html' ? 'Building offline HTML…' : 'Packing README and figures…');
    if (format === 'html') {
      const blob = await html(notebook, assets);
      return blob;
    }
    return zip(markdown(notebook, assets, language), assets);
  }
  return {prepare, embedFigures};
})();
