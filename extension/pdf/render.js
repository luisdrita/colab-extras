// All notebook content is data. Only bundled renderers create active page markup.
const notebookPDF = (() => {
  const markdown = window.markdownit({html: true}).use(texmath, {engine: katex, delimiters: ['dollars', 'brackets']});
  const tags = 'a abbr b blockquote br caption code col colgroup dd del details div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr i img kbd li mark ol p pre s small span strong sub summary sup table tbody td th thead tfoot tr u ul'.split(' ');
  const raster = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
  const asText = value => Array.isArray(value) ? value.join('') : String(value ?? '');
  const element = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  for (const rule of ['math_inline', 'math_inline_double', 'math_block', 'math_block_eqno']) {
    markdown.renderer.rules[rule] = (tokens, i, options, env) => {
      const token = tokens[i];
      const index = env.formulas.push({tex: token.content, display: rule !== 'math_inline', number: rule === 'math_block_eqno' ? token.info : ''}) - 1;
      return '<span data-formula="' + index + '"></span>';
    };
  }
  function math(tex, display) {
    const node = element(display ? 'div' : 'span');
    katex.render(tex, node, {displayMode: display, throwOnError: false, trust: false, maxSize: 25});
    return node;
  }
  function baseURL(source) {
    const url = new URL(source);
    const github = url.pathname.match(/^\/github\/([^/]+\/[^/]+)\/blob\/(.+)$/);
    return github ? new URL(github[1] + '/' + github[2], 'https://raw.githubusercontent.com/') : url;
  }
  function imageURL(src, attachments, base) {
    if (src.startsWith('attachment:')) {
      let name;
      try { name = decodeURIComponent(src.slice(11)); } catch { return ''; }
      const data = attachments?.[name];
      const type = [...raster, 'image/svg+xml'].find(type => data && Object.hasOwn(data, type));
      if (!type) return '';
      const value = asText(data[type]);
      if (type === 'image/svg+xml' && value.trimStart().startsWith('<')) {
        return URL.createObjectURL(new Blob([value], {type}));
      }
      return 'data:' + type + ';base64,' + value.replace(/\s/g, '');
    }
    if (/^data:image\/(?:png|jpeg|webp|gif|svg\+xml)[;,]/i.test(src)) return src;
    if (!src || src.startsWith('#')) return '';
    try {
      const url = new URL(src, base);
      return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
    } catch { return ''; }
  }
  function unavailableImage(img) {
    return element('span', img.alt ? 'Image unavailable (' + img.alt + ')' : 'Image unavailable', 'unavailable');
  }
  // Defer all image requests until their URL has been resolved against the source notebook.
  DOMPurify.addHook('uponSanitizeAttribute', (node, attr) => {
    if (attr.attrName === 'class') {
      attr.keepAttr = node.localName === 'code' && /^language-[a-z0-9_+#.-]{1,40}$/i.test(attr.attrValue);
    }
    if (node.localName === 'img' && attr.attrName === 'src') {
      node.setAttribute('data-image-source', attr.attrValue);
      attr.keepAttr = false;
    }
  });
  function rich(source, context, isMarkdown) {
    const env = {formulas: []};
    const html = isMarkdown ? markdown.render(source, env) : source;
    // Keep inline SVG charts in Chrome's inert image context, including their own styles.
    let content = html;
    if (/<svg[\s>]/i.test(html)) {
      const template = document.createElement('template');
      template.innerHTML = html;
      for (const svg of template.content.querySelectorAll('svg')) {
        const img = template.content.ownerDocument.createElement('img');
        img.alt = svg.querySelector('title')?.textContent || 'Notebook figure';
        img.setAttribute('src', 'data:image/svg+xml;charset=utf-8,' +
          encodeURIComponent(new XMLSerializer().serializeToString(svg)));
        svg.replaceWith(img);
      }
      content = template.content;
    }
    const fragment = DOMPurify.sanitize(content, {
      RETURN_DOM_FRAGMENT: true, ALLOWED_TAGS: tags, ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false,
      SANITIZE_NAMED_PROPS: true,
      ALLOWED_ATTR: ['class', 'id', 'name', 'alt', 'title', 'href', 'src', 'colspan', 'rowspan', 'start', 'data-image-source', 'data-formula']
    });
    for (const img of fragment.querySelectorAll('img')) {
      const url = imageURL(img.dataset.imageSource || '', context.attachments, context.base);
      img.removeAttribute('data-image-source');
      if (url && context.portable) img.dataset.exportSrc = url;
      else if (url) { img.referrerPolicy = 'no-referrer'; img.src = url; }
      else img.replaceWith(unavailableImage(img));
    }
    for (const a of fragment.querySelectorAll('a[href]')) {
      try {
        const href = a.getAttribute('href');
        if (href.startsWith('#')) a.dataset.notebookAnchor = href.slice(1);
        const url = new URL(href, context.base);
        if (['https:', 'http:', 'mailto:'].includes(url.protocol)) {
          a.href = url.href; a.target = '_blank'; a.rel = 'noopener noreferrer';
        } else a.removeAttribute('href');
      } catch { a.removeAttribute('href'); }
    }
    for (const placeholder of fragment.querySelectorAll('[data-formula]')) {
      const formula = env.formulas[Number(placeholder.dataset.formula)];
      if (formula) {
        const result = math(formula.tex, formula.display);
        if (formula.number) result.append(document.createTextNode(' (' + formula.number + ')'));
        placeholder.replaceWith(result);
      }
    }
    for (const anchor of fragment.querySelectorAll('a[name]')) {
      if (!anchor.id) anchor.id = anchor.getAttribute('name');
    }
    for (const details of fragment.querySelectorAll('details')) details.open = true;
    return fragment;
  }
  function terminal(value) {
    return asText(value).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\r+(?=\n|$)/g, '').replace(/[^\n]*\r/g, '');
  }
  function output(item, context) {
    const box = element('div', undefined, 'output');
    const data = item.data || {};
    if (item.output_type === 'stream') box.append(element('pre', terminal(item.text)));
    else if (item.output_type === 'error') {
      box.classList.add('error');
      const trace = item.traceback?.length ? item.traceback.join('\n') : [item.ename, item.evalue].filter(Boolean).join(': ');
      box.append(element('pre', terminal(trace)));
    } else {
      const type = ['image/svg+xml', ...raster].find(type => data[type]);
      if (type) {
        const img = element('img', undefined, 'figure');
        img.alt = asText(data['text/plain']) || 'Notebook figure';
        img.src = type === 'image/svg+xml' ? URL.createObjectURL(new Blob([asText(data[type])], {type}))
          : 'data:' + type + ';base64,' + asText(data[type]).replace(/\s/g, '');
        box.append(img);
      } else if (data['text/html']) {
        const fragment = rich(asText(data['text/html']), context, false);
        if (fragment.textContent.trim() || fragment.querySelector('img,table')) box.append(fragment);
      }
      if (!box.hasChildNodes()) {
        if (data['text/markdown']) box.append(rich(asText(data['text/markdown']), context, true));
        else if (data['text/latex']) {
          const latex = asText(data['text/latex']).trim();
          const match = /^(?:\$\$([\s\S]*)\$\$|\$([\s\S]*)\$|\\\[([\s\S]*)\\\]|\\\(([\s\S]*)\\\))$/.exec(latex);
          box.append(math(match ? match.slice(1).find(group => group !== undefined) : latex, true));
        } else if (Object.hasOwn(data, 'text/plain')) box.append(element('pre', terminal(data['text/plain'])));
        else if (Object.hasOwn(data, 'application/json')) box.append(element('pre', JSON.stringify(data['application/json'], null, 2)));
        else box.append(element('p', context.portable ? 'This output has no static representation.' : 'This output has no printable representation.', 'unavailable'));
      }
    }
    return box;
  }
  function cell(item, base, portable = false) {
    const node = element('section', undefined, 'cell');
    const id = item.id || item.metadata?.id;
    if (id) node.id = 'cell-' + id;
    const context = {base, portable, attachments: item.attachments};
    if (item.cell_type === 'code') node.classList.add('code-cell');
    const source = asText(item.source);
    if (item.cell_type === 'markdown') {
      node.classList.add('markdown'); node.append(rich(source, context, true));
    } else {
      if (source) node.append(element('pre', source, 'input'));
      for (const result of item.outputs || []) node.append(output(result, context));
    }
    return node;
  }
  function linkSections(container) {
    const headings = new Map();
    for (const heading of container.querySelectorAll('.cell :is(h1,h2,h3,h4,h5,h6)')) {
      const base = heading.textContent.trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\s-]/gu, '').replace(/\s+/g, '-');
      if (!base) continue;
      let slug = base, suffix = 0;
      while (headings.has(slug)) slug = base + '-' + ++suffix;
      if (!heading.id) heading.id = 'heading-' + slug;
      headings.set(slug, heading);
    }
    for (const link of container.querySelectorAll('a[data-notebook-anchor]')) {
      const raw = link.dataset.notebookAnchor;
      const cellId = new URLSearchParams(raw).get('scrollTo');
      let name = raw;
      try { name = decodeURIComponent(raw); } catch { /* Keep the original anchor. */ }
      const target = cellId ? document.getElementById('cell-' + cellId)
        : document.getElementById('user-content-' + name) || headings.get(name.toLowerCase());
      if (target) {
        link.setAttribute('href', '#' + encodeURIComponent(target.id));
        link.removeAttribute('target');
      }
      delete link.dataset.notebookAnchor;
    }
  }
  return {baseURL, cell, linkSections};
})();
