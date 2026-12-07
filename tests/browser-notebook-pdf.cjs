// PLAYWRIGHT_MODULE=... node tests/browser-notebook-pdf.cjs [directory for fixture PDFs]
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

(async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'colab-notebook-pdf-'));
  const artifacts = process.argv[2] || profile;
  await fs.mkdir(artifacts, {recursive: true});
  const ext = process.env.COLAB_EXTENSION || path.resolve(__dirname, '../extension');
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true,
    args: ['--disable-extensions-except=' + ext, '--load-extension=' + ext]
  });
  try {
    const url = 'https://colab.research.google.com/drive/pdf-fixture';
    await context.route(url, route => route.fulfill({contentType: 'text/html', path: path.join(__dirname, 'notebook-menu.html')}));
    const source = await context.newPage();
    await source.goto(url);
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="440" height="105" viewBox="0 0 440 105"><rect width="440" height="105" fill="#eff5fa"/><path d="M24 74 L120 58 L220 68 L310 36 L414 24" fill="none" stroke="#196d9c" stroke-width="4"/></svg>';
    const cells = [
      {cell_type: 'markdown', source: ['# Model evaluation\n\n', 'An inline equation $r_i^2$ and a literal \x60$5\x60.\n\n', '$$\\frac{1}{n}\\sum_{i=1}^n x_i$$\n\n', '| Run | Accuracy |\n|---|---:|\n| First | 0.92 |\n\n', '![Learning curve](attachment:curve.svg)'], attachments: {'curve.svg': {'image/svg+xml': Buffer.from(svg).toString('base64')}}},
      {cell_type: 'code', source: ['print("metrics")\n','display(results)'], outputs: [
        {output_type: 'stream', text: ['metrics\n', '\u001b[32maccuracy: 0.92\u001b[0m']},
        {output_type: 'display_data', data: {'text/html': '<style>body{display:none}</style><table><thead><tr><th>Fold</th><th>Score</th></tr></thead><tbody><tr><td>A</td><td>0.93</td></tr></tbody></table>'}},
        {output_type: 'display_data', data: {'text/html': '<figure>' + svg + '<figcaption>HTML figure</figcaption></figure>'}},
        {output_type: 'display_data', data: {'text/latex': '\\[y=\\sqrt{x}\\]'}},
        {output_type: 'display_data', data: {'image/svg+xml': svg, 'text/plain': 'Validation curve'}},
        {output_type: 'display_data', data: {'text/html': '<script>document.body.remove()</script><div></div>', 'text/plain': 'Widget summary'}},
        {output_type: 'display_data', data: {'application/vnd.jupyter.widget-view+json': {model_id: 'fixture'}}},
        {output_type: 'error', ename: 'ValueError', evalue: 'missing column', traceback: ['ValueError: missing column']}
      ]},
      {cell_type: 'markdown', source: '## Epoch log\n\nThe complete run follows.'},
      {cell_type: 'code', source: 'for epoch in epochs:\n    print(epoch)', outputs: [{output_type: 'stream', text: Array.from({length: 135}, (_, i) => 'Epoch ' + (i + 1) + ' completed.').join('\n')}]},
      {cell_type: 'markdown', source: '## End of notebook\n\nLast cell. ' + '<!--' + 'a'.repeat(700000) + '-->'}
    ];
    cells[2].id = 'epoch-log';
    cells[2].source += '\n\n## Epoch log\n\nRepeated heading. <a name="appendix">Appendix text</a>';
    cells[0].source.push('\n\n[First log](#epoch-log) · [Second log](#epoch-log-1) · [Cell link](#scrollTo=epoch-log) · [Appendix](#appendix)');
    cells[0].source.push('\n\n![Raw SVG](attachment:raw.svg) · ![Corrupt plot](attachment:corrupt.png)');
    cells[0].attachments['raw.svg'] = {'image/svg+xml': [svg.slice(0, 75), svg.slice(75)]};
    cells[0].attachments['corrupt.png'] = {'image/png': 'iVBORw0KGgoAAA=='};
    cells[1].outputs.push({output_type: 'stream', text: 'Start\r\n15%\r100% finished\r'});
    await source.evaluate(cells => {
      window.colab.global.notebook.getNotebookModel = () => ({
        getTitle: () => 'Model evaluation.ipynb', getIpynbJson: options => {
          if (options.outputs !== 2 || !options.inlineEmbeddedOutputs) throw Error('Missing current outputs');
          return {cells, metadata: {kernelspec: {language: 'python'}}};
        }
      });
    }, cells);
    async function exportThroughFileMenu(label = 'Download .pdf') {
      await source.bringToFront();
      await source.getByRole('button', {name: 'File', exact: true}).click();
      await source.getByRole('button', {name: 'Download', exact: true}).click();
      await source.getByRole('menuitem', {name: label, exact: true}).click();
    }
    const dialogs = [];
    let pagesOpened = 0;
    context.on('page', () => pagesOpened++);
    source.on('dialog', async dialog => { dialogs.push(dialog.type()); await dialog.dismiss(); });
    // A print call in any frame is a regression even if headless Chrome ignores it.
    await context.addInitScript(() => { window.print = () => console.error('unexpected export print dialog'); });
    source.on('console', m => { if (m.text() === 'unexpected export print dialog') dialogs.push('print'); });
    const circle = source.locator('[data-cfz-export-progress]');
    const toolbar = source.locator('.file-tree-buttons');
    const pane = source.locator('colab-file-browser');
    // Capture even a very fast export between the trusted click and download event.
    await source.evaluate(() => {
      window.exportUI = {starts: 0, popups: 0};
      new MutationObserver(records => {
        for (const record of records) for (const node of record.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.matches('[data-cfz-export-progress]') && record.target.matches('.file-tree-buttons')) window.exportUI.starts++;
          if (node.matches('#colab-extras-exports')) window.exportUI.popups++;
        }
      }).observe(document.body, {subtree: true, childList: true});
    });
    const downloads = [];
    source.on('download', file => downloads.push(file.suggestedFilename()));
    async function download(label, filename) {
      const before = pagesOpened;
      const starts = await source.evaluate(() => window.exportUI.starts);
      const received = source.waitForEvent('download');
      await exportThroughFileMenu(label);
      const file = await received;
      assert.equal(file.suggestedFilename(), filename);
      await circle.waitFor({state: 'detached'});
      assert.deepEqual(await source.evaluate(() => window.exportUI), {starts: starts + 1, popups: 0});
      const local = path.join(artifacts, filename);
      await file.saveAs(local);
      assert.equal(pagesOpened, before);
      assert.deepEqual(dialogs, []);
      assert.equal(source.url(), url);
      return local;
    }
    const saved = await download('Download .pdf', 'Model evaluation.pdf');
    const pdf = await fs.readFile(saved);
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    assert.ok(pdf.length > 15000);
    assert.ok((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length > 1);
    const remote = 'https://figure.example/chart.png';
    await context.route(remote, route => route.fulfill({contentType: 'image/png',
      headers: {'Access-Control-Allow-Origin': '*'}, body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgmNAAAAGkARGfhGMqAAAAAElFTkSuQmCC', 'base64')}));
    await context.route('https://figure.example/missing.png', route => route.fulfill({status: 404}));
    await source.evaluate(url => {
      const model = window.colab.global.notebook.getNotebookModel();
      const snapshot = model.getIpynbJson({outputs: 2, inlineEmbeddedOutputs: true});
      snapshot.cells.push({cell_type: 'markdown', source: '![Remote plot](' + url + ')\n\n![Missing plot](https://figure.example/missing.png)'});
      snapshot.cells.push({cell_type: 'code', source: 'label = "' + String.fromCharCode(96).repeat(3) + '"', outputs: []});
    }, remote);
    for (const [label, filename] of [
      ['Download .html', 'Model evaluation.html'],
      ['Download Markdown with images (.zip)', 'Model evaluation.zip']
    ]) {
      const local = await download(label, filename);
      if (filename.endsWith('.html')) {
        const reader = await context.newPage();
        const requests = [];
        reader.on('request', request => { if (/^https?:/.test(request.url())) requests.push(request.url()); });
        await context.setOffline(true);
        try {
          await reader.goto(require('node:url').pathToFileURL(local).href);
          assert.equal(await reader.locator('script, link[rel=stylesheet]').count(), 0);
          assert.equal(await reader.locator('details.code-fold').count(), 3);
          assert.equal(await reader.locator('.code-fold pre').first().isVisible(), false);
          await reader.locator('.code-fold > summary').first().click();
          assert.equal(await reader.locator('.code-fold pre').first().isVisible(), true);
          assert.ok(await reader.getByText('Widget summary').isVisible());
          assert.equal(await reader.locator('.katex').count(), 3);
          assert.equal(await reader.locator('img[alt="Raw SVG"]').count(), 1);
          assert.ok(await reader.getByText('Image unavailable (Corrupt plot)').isVisible());
          assert.ok(await reader.getByText('100% finished', {exact: false}).isVisible());
          const targets = await reader.locator('a[href^="#"]').evaluateAll(links =>
            links.map(link => document.getElementById(decodeURIComponent(link.hash.slice(1)))?.id));
          assert.deepEqual(targets, ['heading-epoch-log', 'heading-epoch-log-1', 'cell-epoch-log', 'user-content-appendix']);
          await reader.getByRole('link', {name: 'Second log'}).click();
          assert.equal(new URL(reader.url()).hash, '#heading-epoch-log-1');
          assert.equal(await reader.locator('img').evaluateAll(async imgs => {
            await Promise.all(imgs.map(img => img.decode()));
            return imgs.filter(img => img.src.startsWith('data:image/') && img.naturalWidth).length;
          }), 5);
          assert.deepEqual(requests, []);
        } finally { await context.setOffline(false); await reader.close(); }
      } else {
        await require('node:util').promisify(require('node:child_process').execFile)('python3', ['-c', [
          'import sys,zipfile,re',
          'z = zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None',
          'md = z.read("README.md").decode(); assert md.startswith("# Model evaluation")',
          'assert "Epoch 135 completed." in md and "Last cell." in md and "Widget summary" in md',
          'assert chr(96)*3+"python" in md and "$r_i^2$" in md',
          'refs = re.findall(r"!\\[[^\\n]*?\\]\\((figures/[^)]+)\\)", md); assert len(refs) == 5, refs',
          'assert chr(96)*4+"python" in md and "Remote plot" in md and "Image unavailable (Missing plot)" in md',
          'assert "100% finished" in md and "15%" not in md and "Appendix text" in md',
          'targets = re.findall(r"\\]\\(#([^)]+)\\)", md); assert len(targets) == 4, targets',
          `assert all(md.count('<a id="'+target+'"></a>') == 1 for target in targets)`,
          'assert set(z.namelist()) == {"README.md", *refs}',
          'assert all(z.read(ref).startswith(bytes([137,80,78,71])) for ref in refs)',
          'assert "attachment:" not in md and "blob:" not in md and "data:image/" not in md'
        ].join('\n'), local]);
      }

    }
    // Hold a linked figure while cancelling. A retry must create just one download.
    let release, started;
    const held = new Promise(resolve => { release = resolve; });
    const loading = new Promise(resolve => { started = resolve; });
    await context.route('https://figure.example/slow.png', async route => {
      started();
      await held;
      await route.fulfill({status: 404}).catch(() => {});
    });
    await source.evaluate(() => {
      const snapshot = window.colab.global.notebook.getNotebookModel().getIpynbJson({outputs: 2, inlineEmbeddedOutputs: true});
      snapshot.cells.push({cell_type: 'markdown', source: '![Slow figure](https://figure.example/slow.png)'});
    });
    await exportThroughFileMenu('Download .html');
    await loading;
    await exportThroughFileMenu('Download .html');
    assert.equal(await circle.count(), 1);
    assert.equal(await toolbar.locator(':scope > :nth-child(5)[data-cfz-export-progress]').count(), 1);
    assert.ok(await circle.getByRole('progressbar').isVisible());
    const cancelHTML = circle.getByRole('button', {name: 'Cancel HTML export'});
    await toolbar.getByRole('button', {name: 'Refresh'}).hover();
    assert.equal(await cancelHTML.evaluate(el => getComputedStyle(el).opacity), '0');
    await circle.hover();
    assert.equal(await cancelHTML.evaluate(el => getComputedStyle(el).opacity), '1');
    assert.equal(await cancelHTML.locator('md-icon').innerText(), 'cancel');
    // Remove and recreate the toolbar, then close and reopen the whole sidebar.
    await toolbar.evaluate(el => { window.detachedToolbar = el; el.remove(); });
    await pane.locator(':scope > [data-cfz-export-progress]').waitFor();
    await pane.evaluate(el => el.append(window.detachedToolbar.cloneNode(true)));
    await toolbar.locator('[data-cfz-export-progress]').waitFor();
    await pane.evaluate(el => { window.detachedPane = el; el.remove(); });
    await circle.waitFor({state: 'detached'});
    assert.equal(await source.locator('iframe[src*="pdf/export.html"]').count(), 1);
    await source.evaluate(() => document.body.append(window.detachedPane));
    await toolbar.locator('[data-cfz-export-progress]').waitFor();
    await exportThroughFileMenu('Download Markdown with images (.zip)');
    assert.equal(await source.locator('iframe[src*="pdf/export.html"]').count(), 2);
    assert.equal(await circle.count(), 1);
    const cancelAll = circle.getByRole('button', {name: 'Cancel all notebook exports'});
    await cancelAll.focus();
    await cancelAll.press('Enter');
    await circle.waitFor({state: 'detached'});
    release();
    assert.equal(await source.locator('iframe[src*="pdf/export.html"]').count(), 0);
    assert.deepEqual(downloads, ['Model evaluation.pdf', 'Model evaluation.html', 'Model evaluation.zip']);
    await download('Download .html', 'Model evaluation.html');
    await source.evaluate(() => { window.colab.global.notebook = null; });
    await exportThroughFileMenu();
    const note = source.locator('[data-colab-extras-export="pdf"] [data-cfz-export-note]');
    await note.waitFor({state: 'attached'});
    assert.equal(await note.isVisible(), false);
    await source.getByRole('button', {name: 'File', exact: true}).click();
    await source.getByRole('button', {name: 'Download', exact: true}).click();
    assert.match(await note.innerText(), /notebook is still loading/i);
    assert.equal(await circle.count(), 0);
    assert.equal(await source.evaluate(() => window.exportUI.popups), 0);
    assert.equal(await source.locator('iframe[src*="pdf/export.html"]').count(), 0);
    assert.deepEqual(downloads, ['Model evaluation.pdf', 'Model evaluation.html', 'Model evaluation.zip', 'Model evaluation.html']);
    console.log('PASS File → Download export, chunked notebook, math, figures, tables, long outputs, static fallback, PDF, offline HTML, Markdown figure ZIP and retryable unavailable notebook. One Files spinner across concurrent exports, pane/toolbar replacement, hover and keyboard cancellation.');
  } finally {
    await context.close();
    await fs.rm(profile, {recursive: true, force: true});
  }
})().catch(error => {console.error(error); process.exitCode = 1;});
