// Check the popup against Chrome's download manager using a disposable profile.
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

(async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'colab-popup-'));
  const extension = process.env.COLAB_EXTENSION || path.resolve(__dirname, '../extension');
  const launch = (dir, profile) => chromium.launchPersistentContext(path.join(tmp, profile), {
    channel: 'chromium', headless: true, downloadsPath: path.join(tmp, 'downloads'),
    args: ['--disable-extensions-except=' + dir, '--load-extension=' + dir]
  });
  async function openPopup(context) {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const page = await context.newPage();
    await page.goto(new URL('popup.html', worker.url()).href);
    return page;
  }
  let context;
  try {
    context = await launch(extension, 'optional-off');
    const off = await openPopup(context);
    await off.getByText(/Optional tracking is off/).waitFor();
    assert.ok(await off.locator('#enable-downloads').isVisible());
    await context.close();

    // Pregrant the optional permission only in this second, disposable install.
    const granted = path.join(tmp, 'granted');
    await fs.cp(extension, granted, {recursive: true});
    const manifestPath = path.join(granted, 'manifest.json');
    const manifest = JSON.parse(await fs.readFile(manifestPath));
    manifest.permissions.push('downloads');
    manifest.optional_permissions = manifest.optional_permissions.filter(p => p !== 'downloads');
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    context = await launch(granted, 'optional-on');
    const popup = await openPopup(context);
    await popup.getByText(/Tracking is active/).waitFor();
    assert.equal(await popup.locator('#enable-downloads').isVisible(), false);

    const page = await context.newPage();
    const fixture = await fs.readFile(path.join(__dirname, 'ui.html'), 'utf8');
    const url = 'https://colab.research.google.com/drive/popup-test';
    await context.route(url, route => route.fulfill({contentType: 'text/html',
      body: fixture.replace('<script src="../extension/colab-zip.js"></script>', '')}));
    await page.goto(url);
    const bytes = [80, 75, 5, 6, ...Array(18).fill(0)]; // Empty ZIP.
    await page.evaluate(data => {
      state.archiveSize = data.length;
      const xhr = kernel.getKernelXhr();
      const fetch = xhr.fetch.bind(xhr);
      xhr.fetch = (url, options) => url === '/files/content/results.zip'
        ? Promise.resolve(new Response(Uint8Array.from(data))) : fetch(url, options);
    }, bytes);
    await page.locator('[data-path="/content/results"] > .file-title-row').click({button: 'right'});
    await page.getByRole('menuitem', {name: 'ZIP and download', exact: true}).click();
    await popup.getByText('results.zip · complete', {exact: true}).waitFor();
    const filename = await popup.evaluate(async () => {
      const {downloads} = await chrome.storage.local.get('downloads');
      const [item] = await chrome.downloads.search({id: downloads[0].id});
      return item.filename;
    });
    assert.equal(path.dirname(filename), path.join(tmp, 'downloads'));
    assert.deepEqual(await fs.readFile(filename), Buffer.from(bytes));
    const remove = popup.getByRole('button', {name: 'Delete local copy'});
    popup.once('dialog', dialog => dialog.dismiss());
    await remove.click();
    assert.ok(await remove.isVisible());
    popup.once('dialog', dialog => dialog.accept());
    await remove.click();
    await remove.waitFor({state: 'detached'});
    assert.equal(await fs.access(filename).then(() => true, () => false), false);
    console.log('PASS optional tracking off/on, new tracked ZIP visible in an open popup, completion, dismissing and confirming removal of the test download');
  } finally {
    try { await context?.close(); } finally { await fs.rm(tmp, {recursive: true, force: true}); }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
