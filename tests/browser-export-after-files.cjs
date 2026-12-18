// Load both the Files fixture and the notebook Download menu into one extension tab.
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

(async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'colab-extras-export-'));
  const ext = process.env.COLAB_EXTENSION || path.resolve(__dirname, '../extension');
  const context = await chromium.launchPersistentContext(temp, {
    channel: 'chromium', headless: true, viewport: {width: 1350, height: 1100},
    args: ['--disable-extensions-except=' + ext, '--load-extension=' + ext]
  });
  try {
    const read = name => fs.readFile(path.join(__dirname, name), 'utf8');
    const [sidebar, menu] = await Promise.all([read('ui.html'), read('notebook-menu.html')]);
    const html = sidebar.replace('<script src="../extension/colab-zip.js"></script>', '')
      .replace('<h1>Colab Extras</h1>', menu.slice(menu.indexOf('<div id="top-menubar"'), menu.indexOf('<colab-file-browser>')))
      .replace('</html>', menu.slice(menu.indexOf('<script>'))
        .replace('window.colab = {global: {notebook: {header}}};', 'window.colab.global.notebook.header = header;'));
    const url = 'https://colab.research.google.com/drive/zip-then-export';
    await context.route(url, route => route.fulfill({contentType: 'text/html', body: html}));
    const page = await context.newPage();
    const downloads = [], errors = [];
    page.setDefaultTimeout(7500);
    page.on('download', file => downloads.push(file));
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(url);
    await page.evaluate(() => {
      const notebook = colab.global.notebook;
      const model = {
        getTitle: () => 'File actions.ipynb',
        getIpynbJson: () => {
          state.reads++;
          if (state.busy-- > 0) throw new Error('Temporary model error');
          return {cells: [{cell_type: 'markdown', source: '# Results'},
            {cell_type: 'code', source: 'print(42)', outputs: [{output_type: 'stream', text: 'Result 42'}]}]};
        }
      };
      notebook.getNotebookModel = () => state.missing-- > 0 ? null : model;
      state.reads = state.busy = state.missing = 0;
    });
    const row = name => page.locator('[data-path="/content/' + name + '"] > .file-title-row');
    const ring = page.locator('[data-cfz-export-progress]');
    const frame = page.locator('iframe[src*="pdf/export.html"]');
    const note = page.locator('[data-cfz-export-note]');
    async function fileAction(label, name = 'results') {
      await row(name).click({button: 'right'});
      await page.getByRole('menuitem', {name: label, exact: true}).click();
      await page.locator('[data-cfz-progress]:not([data-cfz-export-progress])').first().waitFor();
    }
    const idle = () => page.waitForFunction(() => !document.querySelector('[data-cfz-progress]:not([data-cfz-export-progress])'));
    async function select(format) {
      await page.locator('#file-menu-button').click();
      await page.locator('#download-submenu-menu-button').click();
      await page.locator('[data-colab-extras-export="' + format + '"]').click();
    }
    async function download(format) {
      const count = downloads.length;
      const [file] = await Promise.all([page.waitForEvent('download'), select(format)]);
      assert.equal(file.suggestedFilename(), 'File actions.' + format);
      assert.equal(await file.failure(), null);
      const bytes = await fs.readFile(await file.path());
      if (format === 'html') assert.match(bytes.toString(), /Result 42/);
      else assert.equal(bytes.subarray(0,5).toString(), '%PDF-');
      await ring.waitFor({state: 'detached'});
      assert.equal(await frame.count(), 0);
      assert.deepEqual(await note.allTextContents(), []);
      assert.equal(downloads.length, count + 1);
    }

    // Reproduce a missing model on one read immediately after compression,
    // and a short run of failed JSON reads immediately after extraction.
    await fileAction('ZIP only');
    await idle();
    await page.evaluate(() => { state.missing = 1; });
    await download('html');
    await download('pdf');
    await fileAction('Extract here', 'demo.zip');
    await idle();
    await page.evaluate(() => { state.busy = 2; });
    await download('pdf');
    await download('html');
    assert.equal(await page.evaluate(() => state.reads), 6);
    console.log('PASS ZIP → HTML/PDF and extraction → PDF/HTML with transient notebook failures');

    // Keep Files busy while the export frame disappears during a rebuild.
    await page.evaluate(() => {
      const tree = document.querySelector('colab-file-browser').currentTree;
      const refresh = tree.refresh;
      tree.refresh = async () => {
        await refresh();
        await new Promise(resolve => { state.release = resolve; });
        tree.refresh = refresh;
      };
      window.addEventListener('message', e => {
        if (e.data?.channel !== 'colab-extras-pdf-snapshot' || !state.dropFrames) return;
        state.dropFrames--;
        document.querySelector('iframe[src*="pdf/export.html"]').remove();
        const bar = document.querySelector('.file-tree-buttons');
        bar.replaceWith(bar.cloneNode(false));
      });
    });
    await fileAction('ZIP and download');
    await page.waitForFunction(() => !!state.release);
    for (const format of ['pdf', 'html']) {
      await page.evaluate(() => { state.dropFrames = 1; });
      await download(format);
      assert.equal(await page.evaluate(() => state.dropFrames), 0);
      assert.equal(await row('results').getByRole('progressbar', {name:'Updating Files…'}).count(), 1);
    }
    await page.evaluate(() => state.release());
    await idle();
    console.log('PASS loss of the renderer during Files refresh recovers both formats exactly once');

    // A second interruption must release the job. A fresh click can retry.
    await page.evaluate(() => { state.dropFrames = 2; });
    await select('html');
    await note.waitFor({state: 'attached'});
    assert.match(await note.textContent(), /interrupted/);
    assert.equal(await ring.count(), 0);
    assert.equal(await frame.count(), 0);
    await download('html');

    // Cancelling during model recovery must stop all delayed reads.
    await page.evaluate(() => { state.busy = 100; state.reads = 0; });
    await select('pdf');
    await page.waitForFunction(() => state.reads > 0);
    await ring.getByRole('button', {name: 'Cancel PDF export'}).press('Enter');
    await ring.waitFor({state: 'detached'});
    const reads = await page.evaluate(() => state.reads);
    await page.evaluate(() => { state.busy = 0; });
    await page.waitForTimeout(600);
    assert.equal(await page.evaluate(() => state.reads), reads);
    assert.equal(await frame.count(), 0);

    // Replacing the document during retry must never export the new notebook.
    await page.evaluate(() => { state.busy = 20; state.reads = 0; });
    await select('html');
    await page.waitForFunction(() => state.reads > 0);
    await page.evaluate(() => {
      colab.global.notebook = {...colab.global.notebook};
      state.busy = 0;
    });
    await note.waitFor({state: 'attached'});
    assert.match(await note.textContent(), /notebook changed/);
    assert.equal(await ring.count(), 0);
    await download('html');
    assert.equal(downloads.length, 8);
    assert.deepEqual(errors, []);
    console.log('PASS recovery is bounded, cancellable, retryable and scoped to the original notebook');
  } finally {
    await context.close();
    await fs.rm(temp, {recursive: true, force: true});
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
