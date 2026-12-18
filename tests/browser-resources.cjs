// Deterministic Colab resource and billing events in a real browser. The
// fixture has no network connection, credentials or GPU requirement.
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

(async () => {
  const browser = await chromium.launch({channel: 'chromium', headless: true});
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setContent('<meta name="colab-folder-zip-version"><colab-connect-button></colab-connect-button>');
    await page.evaluate(() => {
      let clock = Date.now();
      Date.now = () => clock;
      customElements.define('colab-usage-sparkline', class extends HTMLElement {
        set(points, label) { this.points = points; this.textContent = label; }
      });
      const kernel = new EventTarget(), monitor = new EventTarget(), paid = new EventTarget();
      const a = window.audit = {state: 'connect', requested: 'A100', calls: [], gpus: [{gpuUtilization: 0}]};
      const model = {getAccelerator: () => 'GPU', getAcceleratorModel: () => a.requested};
      kernel.getState = () => a.state;
      kernel.isConnected = () => ['connected', 'busy'].includes(a.state);
      kernel.getKernelXhr = () => ({fetch: async (url, options) => {
        a.calls.push([url, options.method, clock]);
        if (a.hold) await new Promise(resolve => { a.release = resolve; });
        if (a.fail) throw new Error('Unavailable');
        return {ok: true, text: async () => ")]}'\n" + JSON.stringify({gpus: a.gpus})};
      }});
      monitor.getCachedUsage = () => a.label ? [{time: clock, usage: {gpu: {label: a.label}}}] : [];
      paid.lastFetched = () => a.info;
      a.setRate = (consumptionRateHourly, assignmentsCount = 1, balance = 100) => {
        a.info = {consumptionRateHourly, assignmentsCount, balance};
        paid.dispatchEvent(new CustomEvent('ccu-info-updated', {detail: {newCcuInfo: a.info}}));
      };
      a.stateChange = state => {
        a.state = state;
        kernel.dispatchEvent(new Event('state_changed'));
      };
      a.connect = (name, kind = 'gce') => {
        kernel.runtime = {kind, getAccelerator: () => name ? 'GPU' : '', getAcceleratorModel: () => name};
        a.stateChange('connected');
      };
      a.tick = seconds => {
        clock += seconds * 1000;
        monitor.dispatchEvent(new Event('UPDATE'));
      };
      a.open = () => {
        document.querySelector('colab-usage-display')?.remove();
        const pane = document.createElement('colab-usage-display');
        const root = pane.attachShadow({mode: 'open'});
        root.innerHTML = '<div class="graphs"><colab-usage-sparkline class="ram"></colab-usage-sparkline></div>';
        document.body.append(pane);
      };
      a.open();
      window.colab = {global: {notebook: {
        appModel: {paidResourceMonitor: paid}, runtimeResourceMonitor: monitor,
        getNotebookModel: () => model, getKernel: () => kernel, toggleResourceViewer: a.open
      }}};
    });
    const file = path.resolve(__dirname, '../extension/resources.js');
    await page.addScriptTag({path: file});
    await page.addScriptTag({path: file}); // A duplicate installation must not poll twice.
    const alerts = page.locator('[data-cfz-gpu-alert]');
    const chart = page.locator('.graphs [data-cfz-units]');
    const detail = page.locator('[data-cfz-gpu-detail]');
    const tick = seconds => page.evaluate(t => audit.tick(t), seconds);
    const count = () => page.evaluate(() => audit.calls.length);
    assert.equal(await alerts.count(), 0);
    assert.equal(await chart.count(), 0);
    await page.evaluate(() => {
      audit.stateChange('allocating');
      audit.requested = 'L4'; // Colab changes metadata to the fallback before connecting.
      audit.stateChange('connecting');
      audit.connect('l4');
    });
    assert.match(await alerts.getAttribute('title'), /A100 requested, L4 assigned/);
    assert.equal(await count(), 0);
    await page.evaluate(() => audit.setRate(6));
    await tick(0);
    assert.equal(await count(), 1);
    assert.equal(await chart.count(), 1);
    assert.ok(await chart.evaluate(el => el.hasAttribute('large') && el.localName === 'colab-usage-sparkline'));
    await tick(30);
    await tick(30);
    assert.match(await chart.innerText(), /0\.10 CU/);
    await page.evaluate(() => {
      audit.stateChange('connecting');
      audit.tick(30);
      audit.stateChange('connected');
      audit.setRate(6);
    });
    assert.match(await alerts.getAttribute('title'), /A100 requested, L4 assigned/);
    assert.match(await chart.innerText(), /0\.10 CU/);
    await page.evaluate(() => audit.setRate(12));
    await tick(30);
    await tick(30);
    assert.match(await chart.innerText(), /0\.30 CU/);
    assert.ok(await chart.evaluate(el => el.points.every((p,i,arr) =>
      p.usage.usage <= p.usage.limit && (!i || p.time < arr[i-1].time))));
    await alerts.click();
    await tick(0);
    assert.equal(await detail.count(), 1);
    assert.match(await chart.innerText(), /0\.30 CU/);
    await detail.getByRole('button', {name: 'Dismiss GPU warning'}).click();
    assert.equal(await alerts.count(), 0);
    console.log('PASS fallback captured before connection, native chart, changing rates, reopen, dismissal');
    for (let i = 0; i < 7; i++) await tick(30);
    assert.equal(await alerts.count(), 0);
    await tick(30);
    assert.equal(await count(), 14);
    assert.match(await alerts.getAttribute('title'), /idle.*12 CU\/h/);
    await page.evaluate(() => { audit.gpus = [{gpuUtilization: 0}, {gpuUtilization: 0.01}]; });
    await tick(60);
    assert.equal(await alerts.count(), 0);
    await page.evaluate(() => { audit.setRate(6); audit.gpus = [{gpuUtilization: 0}]; });
    await tick(60);
    for (let i = 0; i < 10; i++) await tick(30);
    assert.equal(await alerts.count(), 1);
    await detail.locator('button').click();
    await tick(30);
    assert.equal(await alerts.count(), 0);
    console.log('PASS five-minute threshold, activity on any GPU clears idle, dismissal persists');
    const total = () => chart.evaluate(el => el.points[0].usage.usage);
    const previous = await total();
    await tick(240);
    assert.equal(await total(), previous);
    assert.match(await chart.getAttribute('title'), /paused/);
    const before = await count();
    await page.evaluate(() => audit.setRate(7, 2));
    await tick(60);
    assert.ok(Math.abs(await total() - previous - 7 / 60) < 1e-8);
    assert.match(await chart.innerText(), /CU total/);
    await page.evaluate(() => audit.setRate(6, 1, 0));
    await tick(60);
    await page.evaluate(() => audit.setRate(0));
    await tick(60);
    await page.evaluate(() => audit.setRate(-1));
    await tick(60);
    assert.equal(await count(), before);
    assert.match(await chart.getAttribute('title'), /paused/);
    assert.equal(await alerts.count(), 0);
    console.log('PASS stale or invalid rates, multiple assignments, free and unbilled sessions do not trigger idle checks');
    await page.evaluate(() => {
      audit.connect('L4');
      audit.setRate(6, 1, 0.02);
    });
    for (let i = 0; i < 10; i++) await tick(30);
    assert.equal(await total(), 0.02);
    assert.equal(await alerts.count(), 0);
    const exhaustedCount = await count();
    await page.evaluate(() => audit.setRate(6, 1, 0.02));
    await tick(60);
    assert.equal(await count(), exhaustedCount);
    assert.equal(await total(), 0.02);
    await page.evaluate(() => audit.setRate(6, 1, 2.02));
    await tick(60);
    assert.match(await chart.innerText(), /0\.12 CU/);
    console.log('PASS small balance bounds estimate, suppresses idle when exhausted, resumes on top-up');
    await page.evaluate(() => { audit.connect('L4'); audit.setRate(6); });
    for (let i = 1; i <= 24; i++) {
      await page.evaluate(i => {
        audit.gpus = [{gpuUtilization: i % 4 === 0 ? 0 : 0.8}];
        audit.tick(15);
      }, i);
      assert.equal(await alerts.count(), 0);
    }
    console.log('PASS repeated 45s busy, 15s quiet workloads do not trigger idle');
    await page.evaluate(() => {
      audit.stateChange('connect');
      audit.requested = 'G4';
      audit.label = 'NVIDIA RTX PRO 6000 Blackwell Server Edition';
      audit.connect('G4');
      audit.setRate(8);
    });
    assert.equal(await alerts.count(), 0);
    await page.evaluate(() => { audit.label = 'NVIDIA A100-SXM4-80GB'; audit.tick(1); });
    assert.match(await alerts.getAttribute('title'), /G4 requested, A100 assigned/);
    await page.evaluate(() => {
      audit.stateChange('connect');
      audit.label = '';
      audit.requested = '';
      audit.connect('H100');
      audit.setRate(6);
    });
    for (let i = 0; i < 4; i++) await tick(60);
    await page.evaluate(() => { audit.fail = true; audit.tick(60); });
    await page.evaluate(() => { audit.fail = false; audit.tick(60); });
    assert.equal(await alerts.count(), 0);
    await page.evaluate(() => { audit.hold = true; audit.tick(60); });
    await page.evaluate(() => {
      audit.stateChange('connect');
      audit.connect('A100', 'local');
      audit.release();
      audit.setRate(20);
    });
    const requests = await count();
    await tick(60);
    assert.equal(await alerts.count(), 0);
    assert.equal(await chart.count(), 0);
    await page.evaluate(() => { audit.connect(''); audit.setRate(1); });
    await tick(60);
    assert.equal(await count(), requests);
    assert.equal(await chart.count(), 1);
    assert.equal(await alerts.count(), 0);
    await page.evaluate(() => audit.stateChange('connect'));
    assert.equal(await chart.count(), 0);
    assert.ok(await page.evaluate(() => audit.calls.every(([url, method]) =>
      url === '/api/colab/resources' && method === 'GET')));
    assert.deepEqual(errors, []);
    console.log('PASS device names, generic request, failed sample, late response, runtime switch, local and CPU sessions');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
