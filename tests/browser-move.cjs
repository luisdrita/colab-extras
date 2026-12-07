// Serve the repository on port 8765. Real browser gestures, disposable Contents API fixture.
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({channel: 'chromium', headless: true});
  try {
    const page = await browser.newPage({viewport: {width: 1280, height: 1100}});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const row = path => page.locator('colab-file-view[data-path="' + path + '"]').locator(':scope > .file-title-row');
    const from = '/content/a.csv', second = '/content/plot #2%.png', dest = '/content/reports';
    const select = async (...paths) => {
      const modifier = await page.evaluate(() => /mac/i.test(navigator.userAgentData?.platform || navigator.platform) ? 'Meta' : 'Control');
      for (const path of paths) await row(path).click({modifiers: [modifier]});
    };
    async function setup(mode = 'normal') {
      await page.goto('http://127.0.0.1:8765/tests/ui.html');
      await page.evaluate(({from, second, dest, mode}) => {
        const pane = document.querySelector('colab-file-browser');
        for (const view of document.querySelectorAll('aside > colab-file-view')) view.remove();
        const files = new Map([[from, 'file'], [second, 'file'], [dest, 'directory'], ['/content/keep', 'file'],
          ['/content/runs', 'directory'], ['/content/runs/inner', 'directory'], ['/content/runs/a.csv', 'file']]);
        if (mode === 'conflict') files.set(dest + '/plot #2%.png', 'file');
        if (mode === 'in-folder') files.set(dest + '/already.txt', 'file');
        const audit = window.moveAudit = {files, calls: [], native: 0, refreshes: [], phase: '', release: null};
        function render() {
          pane.replaceChildren();
          for (const [path, type] of files) {
            const view = document.createElement('colab-file-view'), name = path.split('/').pop();
            view.file = {name, path: path.slice(1), isDirectory: type === 'directory'};
            view.dataset.path = path; view.draggable = true;
            view.style.cssText = 'padding:2px 8px';
            const row = document.createElement('div');
            row.className = 'file-title-row'; row.textContent = name; view.append(row);
            view.isOpen = () => type === 'directory'; view.refresh = async () => {audit.refreshes.push(path);};
            view.addEventListener('dragstart', () => { audit.native++; });
            const parent = [...pane.querySelectorAll('colab-file-view')].find(v => v.dataset.path === path.slice(0, path.lastIndexOf('/')));
            (parent || pane).append(view);
          }
        }
        render();
        pane.currentTree = {refresh: async () => {
          render(); audit.refreshes.push('/');
          if (mode === 'refresh') await hold('refresh');
        }, querySelectorAll: selector => pane.querySelectorAll(selector)};
        function hold(phase) { audit.phase = phase; return new Promise(resolve => {audit.release = resolve;}); }
        function json(data, status = 200) {return new Response(JSON.stringify(data), {status});}
        kernel.getKernelXhr().fetch = async (url, opts) => {
          const path = '/' + decodeURIComponent(url.split('?')[0].split('/api/contents/')[1]);
          if (opts.method === 'GET') {
            const content = [...files.keys()].filter(k => k.slice(0, k.lastIndexOf('/')) === path).map(k => ({name: k.split('/').pop()}));
            return files.has(path) ? json({type: files.get(path), content}) : json({}, 404);
          }
          if (opts.method !== 'PATCH') throw Error('Unexpected ' + opts.method);
          const target = '/' + JSON.parse(opts.body).path;
          audit.calls.push([path, target]);
          if (mode === 'hold' && audit.calls.length === 1) await hold('patch');
          if (files.has(target)) return json({}, 409);
          for (const [entry, kind] of [...files]) if (entry === path || entry.startsWith(path + '/')) {
            files.delete(entry); files.set(target + entry.slice(path.length), kind);
          }
          if (mode === 'timeout') throw new Error('Timed out reading move response');
          return json({});
        };
      }, {from, second, dest, mode});
    }
    const moved = () => page.evaluate(() => moveAudit.calls);
    const idle = () => page.waitForFunction(() => !document.querySelector('[data-cfz-progress]'));
    await setup('refresh'); await select(from, second); await row(second).dragTo(row(dest));
    await page.waitForFunction(() => moveAudit.phase === 'refresh');
    assert.equal(await row(dest).getByRole('progressbar').count(), 1);
    assert.deepEqual(await moved(), [[from, dest + '/a.csv'], [second, dest + '/plot #2%.png']]);
    await page.evaluate(() => moveAudit.release()); await idle();
    assert.equal(await row(dest + '/plot #2%.png').count(), 1);
    assert.equal(await row('/content/keep').count(), 1);
    assert.equal(await page.evaluate(() => moveAudit.native), 0);
    assert.ok(await page.evaluate(dest => moveAudit.refreshes.includes(dest), dest));
    console.log('PASS drag either selected row, move both once, preserve the unselected file, wait for open destination refresh');

    await setup(); await select(dest, from, second); await row(from).dragTo(row(dest)); await idle();
    assert.deepEqual(await moved(), [[from, dest + '/a.csv'], [second, dest + '/plot #2%.png']]);
    console.log('PASS dropping onto a destination that was selected while opening it moves only the other items');

    await setup(); await select(from, second);
    const modifier = await page.evaluate(() => /mac/i.test(navigator.userAgentData?.platform || navigator.platform) ? 'Meta' : 'Control');
    await page.keyboard.down(modifier);
    try {await row(second).dragTo(row(dest));} finally {await page.keyboard.up(modifier);}
    await idle(); assert.equal((await moved()).length, 2);
    console.log('PASS keeping the selection modifier held during a drag still moves the group');

    await setup('in-folder'); await select(dest + '/already.txt', from); await row(from).dragTo(row(dest)); await idle();
    assert.deepEqual(await moved(), [[from, dest + '/a.csv']]);
    assert.equal(await row(dest + '/already.txt').count(), 1);

    await setup('conflict'); await select(from, second); await row(from).dragTo(row(dest)); await idle();
    assert.deepEqual(await moved(), []); assert.match(await page.locator('[data-path="/content/reports"] > [data-cfz-status]').innerText(), /Name conflict/);
    await setup(); await select(from, '/content/runs/a.csv'); await row(from).dragTo(row(dest)); await idle();
    assert.deepEqual(await moved(), []);
    console.log('PASS destination collision and two selected files with the same name both leave the group in place');

    await setup(); await select(from, '/content/runs'); await row(from).dragTo(row('/content/runs/inner'));
    await row(from).dragTo(row('/content/keep')); assert.deepEqual(await moved(), []);
    await row('/content/runs').dragTo(row(dest)); await idle();
    assert.equal(await row(dest + '/runs/a.csv').count(), 1); assert.equal((await moved()).length, 2);
    console.log('PASS nested folders move with contents; dropping on a file or inside a selected folder does nothing');

    await setup('hold'); await select(from, second); await row(from).dragTo(row(dest));
    await page.waitForFunction(() => moveAudit.phase === 'patch');
    await row(second).hover(); await row(second).getByRole('button', {name:'Cancel action'}).click();
    await page.evaluate(() => moveAudit.release()); await idle(); assert.equal((await moved()).length, 1);
    assert.ok(await row(second).isVisible()); assert.equal(await row(second).getAttribute('data-cfz-selected'), '');
    await setup('timeout'); await select(from, second); await row(from).dragTo(row(dest)); await idle();
    assert.equal((await moved()).length, 1); assert.match(await page.locator('[data-path="/content/reports"] > [data-cfz-status]').innerText(), /Could not confirm/);
    console.log('PASS cancellation stops remaining moves; an uncertain response is never replayed');

    await setup(); await select(from); await row(from).dragTo(row(dest)); assert.equal(await page.evaluate(() => moveAudit.native), 1);
    await select(second); await row('/content/keep').dragTo(row(dest)); assert.equal(await page.evaluate(() => moveAudit.native), 2);
    await page.evaluate(() => window.addEventListener('dragover', () => {kernel.runtime = {};}, {once:true, capture:true}));
    await row(second).dragTo(row(dest)); assert.deepEqual(await moved(), []);
    assert.deepEqual(errors, []);
    console.log('PASS single or unselected drags stay native; runtime switches abandon the group drag');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
