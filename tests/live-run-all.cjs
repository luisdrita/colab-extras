// Opt-in integration test. Requires Playwright Chromium, network access and
// Jupyter Notebook 6. Connects the public Colab notebook to a disposable server
// on loopback using Colab's local runtime dialog. Runs only the test cells defined below.
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {randomBytes} = require('node:crypto');
const net = require('node:net');
const {once} = require('node:events');

async function startRuntime(tmp, root) {
  const socket = net.createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const token = randomBytes(32).toString('hex');
  const url = 'http://127.0.0.1:' + port;
  const args = ['--no-browser', '--NotebookApp.allow_origin=https://colab.research.google.com',
    '--NotebookApp.terminado_settings=' + JSON.stringify({shell_command:['/bin/bash','--noprofile','--norc','-i']}),
    '--NotebookApp.allow_credentials=True', '--NotebookApp.ip=127.0.0.1', '--NotebookApp.port_retries=0',
    '--NotebookApp.notebook_dir=' + root, '--NotebookApp.port=' + port, '--ContentsManager.allow_hidden=True'];
  const python = process.env.JUPYTER_PYTHON || 'python3';
  const server = spawn(python, ['-c',
    'import os, sys; from notebook.notebookapp import NotebookApp; NotebookApp.launch_instance(argv=sys.argv[1:]+["--NotebookApp.token="+os.environ.pop("CE_TEST_TOKEN")])',
    ...args], {cwd: root, env: {...process.env, SHELL: '/bin/bash', HOME: tmp,
      PATH: path.isAbsolute(python) ? path.dirname(python) + ':' + process.env.PATH : process.env.PATH,
      CE_TEST_TOKEN: token, JUPYTER_CONFIG_DIR: path.join(tmp, 'config'),
      JUPYTER_RUNTIME_DIR: path.join(tmp, 'runtime'), IPYTHONDIR: path.join(tmp, 'ipython')}, stdio: 'ignore'});
  await once(server, 'spawn');
  return {server, url, token};
}

async function testNotebook(ctx, content, backendUrl) {
  await ctx.grantPermissions(['local-network-access'], {origin: 'https://colab.research.google.com'});
  const page = await ctx.newPage();
  page.setDefaultTimeout(90000);
  await page.goto('https://colab.research.google.com/notebooks/intro.ipynb', {waitUntil: 'domcontentloaded'});
  await page.locator('meta[name="colab-folder-zip-version"]').waitFor({state: 'attached'});
  await page.getByRole('button', {name: /Additional connection options/i}).click();
  await page.getByText(/Connect to a local runtime/i).first().click();
  await page.getByRole('textbox', {name: /Backend URL/}).fill(backendUrl);
  await page.getByRole('button', {name: 'Connect', exact: true}).click();
  await page.getByRole('button', {name: /Local \(Python/}).waitFor();
  await page.locator('.local-kernel-dialog[open]').waitFor({state: 'hidden'});



  page.setDefaultTimeout(120000);
  const control = page.locator('[data-cfz-run-all]');
  const check = control.locator('input');
  assert.equal(await control.locator('label').innerText(),'ZIP, download & disconnect');
  assert.equal(await check.getAttribute('aria-label'),'ZIP, download & disconnect after running cells finish');
  assert.match(await control.locator('label').getAttribute('title'),/10 seconds/);
  const native = page.locator('#toolbar-run-button');
  const play = page.locator('button[aria-label="Run cell"]');
  const progress = control.locator('[data-cfz-progress]');
  const ring = control.locator('[data-countdown]');
  const filesProgress = page.locator('.file-tree-buttons [data-cfz-progress]');
  const center = locator => locator.evaluate(el=>{
    const box=el.getBoundingClientRect(), parent=el.closest('[data-cfz-run-all]').getBoundingClientRect();
    return [box.left+box.width/2-parent.left,box.top+box.height/2-parent.top];
  });
  const checkboxCenter=await center(check);
  const untouched = async () => {
    assert.equal((await downloads()).length,0);
    assert.deepEqual((await fs.readdir(content)).filter(n=>n.endsWith('.zip')||n.startsWith('.colab-folder-zip-')),[]);
  };
  const countdown = async () => {
    await page.waitForFunction(() => document.querySelector('[data-cfz-run-all] [data-countdown]') ||
      !document.querySelector('[data-cfz-run-all] input').checked);
    assert.equal(await ring.isVisible(), true, await control.innerText());
    assert.equal(await check.isVisible(),false);
    assert.deepEqual(await center(ring),checkboxCenter);
    assert.equal(await filesProgress.count(),0);
    assert.equal(await connected(), true);
    const seconds = Number(await ring.locator('.seconds').textContent());
    assert.ok(seconds >= 8 && seconds <= 10, String(seconds));
    assert.equal(await ring.getByRole('progressbar').getAttribute('aria-valuenow'), String(seconds*10));
    assert.match(await ring.getByRole('progressbar').getAttribute('aria-label'), /Zipping outputs in/);
    await untouched();
  };
  const verifyZip = async expected => {
    const [file] = await downloads();
    assert.equal(file.state,'complete');
    assert.equal(file.exists,true);
    assert.equal(file.fileSize,file.bytesReceived);
    const {execFileSync} = require('node:child_process');
    execFileSync(process.env.JUPYTER_PYTHON || 'python3', ['-c',
      'import sys,zipfile,json; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; assert {n:z.read(n).decode() for n in z.namelist()}==json.loads(sys.argv[2]),z.namelist()',
      file.filename, JSON.stringify(expected)]);
  };
  const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
  const connected = () => page.evaluate(() => colab.global.notebook.getKernel().isConnected());
  const downloads = () => worker.evaluate(async () => (await chrome.downloads.search({orderBy:['-startTime']})).map(
    ({state,bytesReceived,fileSize,exists,filename}) => ({state,bytesReceived,fileSize,exists,filename})));
  const reset = async codes => page.evaluate(codes => {
    // Replace the public demo only in this anonymous, disposable tab.
    const notebook = colab.global.notebook;
    if (notebook.isExecuting()) throw new Error('Test started too early');
    notebook.removeCells([...notebook.getCells()]);
    for (const source of codes) {
      const id = notebook.addNewCell('code');
      notebook.getCells().find(c => c.getCellId() === id).getModel().setText(source);
    }
    const cells = notebook.getCells();
    if (cells.length !== codes.length || cells.some((c,i) => c.getModel().getText() !== codes[i]))
      throw new Error('The scratch notebook contains unexpected code.');
  }, codes);
  const idle = async () => {
    await page.waitForFunction(() => !document.querySelector('[data-cfz-run-all] input').checked &&
      !document.querySelector('[data-cfz-run-all] [data-cfz-progress]') && !colab.global.notebook.isExecuting());
    assert.equal(await check.isVisible(),true);
    assert.equal(await filesProgress.count(),0);
  };
  const start = async codes => {
    await reset(codes);
    await check.check();
    await native.click();
  };
  const cancelRing = async () => {
    await ring.hover();
    const cancel=ring.getByRole('button',{name:'Cancel ZIP, download & disconnect'});
    assert.equal(await cancel.evaluate(el=>getComputedStyle(el).opacity),'1');
    await cancel.click();
    await idle();
  };
  const noArchive = async reason => {
    await idle();
    assert.match(await control.innerText(), reason);
    assert.equal(await connected(), true);
    assert.equal((await downloads()).length, 0);
    assert.equal((await fs.readdir(content)).some(n=>n.endsWith('.zip')), false);
  };
  await reset(['print(123)']);
  await native.click();
  await page.waitForFunction(() => colab.global.notebook.getCells()[0].getModel().outputs.currentOutput?.info?.status === 'ok' &&
    !colab.global.notebook.isExecuting());
  assert.equal(await check.isChecked(), false);
  assert.equal((await downloads()).length, 0);
  console.log('PASS unchecked native Run all');
  await start(['open("content/partial.txt", "w").write("partial")', 'raise ValueError("intentional test")', 'print(42)']);
  await noArchive(/failed|skipped/);
  console.log('PASS failed cell and partial output, connected');
  await start(['print(42)']);
  await noArchive(/No new/);
  console.log('PASS no generated files, connected');
  await start(['import time; time.sleep(2)', 'print("finished")']);
  await page.waitForFunction(() => colab.global.notebook.isExecuting());
  await check.uncheck();
  await page.waitForFunction(() => !colab.global.notebook.isExecuting());
  await noArchive(/cancelled/);
  console.log('PASS cancel automation during execution, cells finish normally');
  await start(['open("content/cancel.txt", "w").write("stop")']);
  await countdown();
  await ring.getByRole('button').press('Enter');
  await idle();
  assert.match(await control.innerText(),/cancelled/);
  assert.equal(await connected(), true);
  await untouched();
  console.log('PASS countdown replaces checkbox with Files closed, keyboard cancellation restores checkbox');
  await start(['open("content/other.txt", "w").write("x")']);
  await countdown();
  await page.evaluate(() => colab.global.notebook.getCells()[0].getModel().setText('print(1234)'));
  await idle();
  assert.equal(await connected(), true);
  assert.match(await control.innerText(), /changed/);
  console.log('PASS code edit during countdown, connected');

  await page.getByRole('button',{name:'Files',exact:true}).click();
  await page.locator('.file-tree-buttons').waitFor();
  await reset(['import time; open("content/early.txt","w").write("before"); time.sleep(4); open("content/late.txt","w").write("after")',
    'raise RuntimeError("unrelated cell must never execute")']);
  await play.first().click();
  await page.waitForFunction(() => colab.global.notebook.isExecuting());
  for(let i=0;i<30 && !(await fs.readdir(content)).includes('early.txt');i++)await page.waitForTimeout(80);
  assert.equal(await fs.readFile(path.join(content,'early.txt'),'utf8'),'before');
  await check.check();
  assert.equal(await page.evaluate(()=>colab.global.notebook.isExecuting()),true);
  assert.equal(await check.isVisible(),true);
  await countdown();
  assert.equal(await ring.locator('.seconds').isVisible(),true,'a stationary pointer must not hide the timer');
  await page.mouse.move(5,5);
  await untouched();
  const font = el => getComputedStyle(el).font;
  assert.equal(await control.locator('label').evaluate(font),await native.locator('md-text-button').evaluate(font));
  if(process.env.CE_SCREENSHOT)await page.screenshot({path:process.env.CE_SCREENSHOT, clip:{x:0,y:0,width:1150,height:390}});
  const first = Number(await ring.locator('.seconds').textContent());
  await page.waitForTimeout(1200);
  assert.ok(Number(await ring.locator('.seconds').textContent())<first);
  await cancelRing();
  assert.equal(await connected(),true);
  assert.equal(await ring.count(),0);
  await untouched();
  console.log('PASS checked during a single cell, matching font, countdown ring and hover cancel before ZIP');

  await reset(['import time; time.sleep(3); open("content/queued.txt","w").write("first")',
    'raise RuntimeError("deliberate queued failure")']);
  await check.check();
  await play.first().click();
  await page.waitForFunction(() => colab.global.notebook.isExecuting());
  await play.last().click();
  await idle();
  assert.match(await control.innerText(),/failed|skipped/);
  assert.equal(await connected(),true);
  await untouched();
  console.log('PASS individual play followed by queued failure, connected and no extra ZIP');

  await check.check();
  await play.first().click();
  await countdown();
  await untouched();
  await cancelRing();
  assert.equal(await connected(),true);
  console.log('PASS checked before a single cell, ignored stale error from unrelated cell');

  await reset(['open("content/first.txt","w").write("start")',
    'import time; time.sleep(5); open("content/second.txt","w").write("end")']);
  await native.click();
  await page.waitForFunction(()=>colab.global.notebook.getCells()[1].getModel().outputs.executionState==='running');
  await check.check();
  await countdown();
  await untouched();
  await cancelRing();
  assert.equal(await connected(),true);
  console.log('PASS checked during the second cell of a queue, only starts countdown at the end');

  await reset(['from pathlib import Path; import time; Path("content/previous.csv").write_text("first cell"); time.sleep(2)',
    'Path("content/early.csv").write_text("before"); time.sleep(4); Path("content/reports/plot.txt").write_text("result")',
    'raise RuntimeError("unrelated cell must never execute")',
    'time.sleep(2); Path("content/metrics.csv").write_text("accuracy,0.98")']);
  const secondPlay = await play.nth(1).elementHandle();
  await play.first().click();
  await page.waitForFunction(() => colab.global.notebook.isExecuting());
  await secondPlay.click();
  await page.waitForFunction(()=>colab.global.notebook.getCells()[1].getModel().outputs.executionState==='running');
  for(let i=0;i<30 && !(await fs.readdir(content)).includes('early.csv');i++)await page.waitForTimeout(80);
  assert.equal(await fs.readFile(path.join(content,'previous.csv'),'utf8'),'first cell');
  assert.equal(await fs.readFile(path.join(content,'early.csv'),'utf8'),'before');
  await check.check();
  assert.equal(await page.evaluate(()=>colab.global.notebook.getCells()[1].getModel().outputs.executionState),'running');
  assert.equal(await ring.count(),0);
  await untouched();
  await countdown();
  await page.waitForTimeout(1450);
  await play.last().click();
  await page.waitForFunction(() => colab.global.notebook.isExecuting() &&
    !document.querySelector('[data-cfz-run-all] [data-countdown]'));
  assert.equal(await check.isVisible(),true);
  assert.equal(await check.isChecked(),true);
  const {watch} = require('node:fs');
  let stagedAt;
  const watcher = watch(content,(_,name)=>{
    if(name?.startsWith('.colab-folder-zip-'))stagedAt??=Date.now();
  });
  const elapsed = await page.evaluate(async () => {
    const cells = colab.global.notebook.getCells();
    await new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>{
        observer.disconnect();
        reject(Error('Countdown did not return after the final cell'));
      },30000);
      const observer=new MutationObserver(()=>{
        if(document.querySelector('[data-cfz-run-all] [data-countdown]')){
          clearTimeout(timeout);observer.disconnect();resolve();
        }
      });
      observer.observe(document.body,{childList:true,subtree:true});
    });
    const finish=cells.at(-1).executionStateChangeTime;
    return {finish,visibleAfter:Date.now()-finish};
  });
  await countdown();
  console.log('PASS new cell reset countdown, visible after',elapsed.visibleAfter,'ms');
  assert.ok(elapsed.visibleAfter>=0 && elapsed.visibleAfter<1000);
  await page.waitForFunction(()=>document.querySelector('[data-cfz-run-all] [data-countdown]')?.shadowRoot.querySelector('.seconds').textContent==='1');
  await untouched();
  assert.equal(await connected(),true);
  console.log('PASS one second left, no temporary jobs, ZIPs or downloads');
  const phases=[];
  await page.exposeFunction('recordRunPhase',(label,visible)=>phases.push([label,visible]));
  await control.evaluate(el=>{
    const caption=el.querySelector('label');
    const observer=new MutationObserver(()=>{
      const progress=el.querySelector('[data-cfz-progress]');
      const visible=!!progress?.getClientRects().length && el.querySelector('input').hidden &&
        !document.querySelector('.file-tree-buttons [data-cfz-progress]');
      window.recordRunPhase(caption.textContent,visible);
      if(!progress)observer.disconnect();
    });
    observer.observe(caption,{childList:true});
  });
  try{
    await control.locator('[data-indeterminate]').waitFor({timeout:5000});
    assert.deepEqual(await center(progress),checkboxCenter);
    if(process.env.CE_SCREENSHOT)await page.screenshot({path:process.env.CE_SCREENSHOT.replace('.png','-spinner.png'),clip:{x:0,y:0,width:1150,height:390}});
    await idle();
  }finally{watcher.close();}
  for(const name of ['Zipping outputs…','Downloading…','Checking ZIP…','Disconnecting…'])
    assert.ok(phases.some(([label,visible])=>label===name&&visible),JSON.stringify(phases));
  console.log('PASS one indicator replaces checkbox throughout ZIP, download, verification and disconnect');
  assert.ok(stagedAt-elapsed.finish>=10000 && stagedAt-elapsed.finish<12000, 'first job at '+(stagedAt-elapsed.finish)+'ms');
  assert.equal(await connected(), false, await control.innerText());
  const [file]=await downloads();
  assert.equal((await downloads()).length,1);
  assert.deepEqual(await fs.readFile(file.filename),await fs.readFile(path.join(content,'outputs.zip')));
  await verifyZip({'previous.csv':'first cell','early.csv':'before','metrics.csv':'accuracy,0.98','reports/plot.txt':'result'});
  assert.equal((await fs.readdir(content)).some(n=>n.startsWith('.colab-folder-zip-')),false);
  console.log('PASS first staging at',stagedAt-elapsed.finish,'ms, verified all outputs, disconnected after',Date.now()-elapsed.finish,'ms');
}
(async () => {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'colab-upload-')));
  const root = path.join(tmp, 'root'), content = path.join(root, 'content');
  let runtime, ctx;
  try {
    await fs.mkdir(path.join(content, 'reports'), {recursive: true});
    for (const name of ['metrics.csv', 'more.txt']) await fs.writeFile(path.join(content, name), name);
    runtime = await startRuntime(tmp, root);
    const {server, url, token} = runtime;
    let ready = false;
    for (let i = 0; i < 100 && server.exitCode === null; i++) {
      try { ready = (await fetch(url + '/api/contents/content?content=0', {headers: {Authorization: 'token ' + token}})).ok; } catch {}
      if (ready) break;
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    assert.ok(ready, 'Could not start Jupyter Notebook 6. Set JUPYTER_PYTHON to its Python executable.');
    // Grant only in this temporary profile so Chrome can confirm real downloads.
    const ext=path.join(tmp,'granted');
    await fs.cp(process.env.COLAB_EXTENSION || path.resolve(__dirname, '../extension'),ext,{recursive:true});
    const manifestPath=path.join(ext,'manifest.json'), manifest=JSON.parse(await fs.readFile(manifestPath));
    manifest.permissions.push('downloads');
    manifest.optional_permissions=[];
    await fs.writeFile(manifestPath,JSON.stringify(manifest));
    ctx = await chromium.launchPersistentContext(path.join(tmp, 'profile'), {
      channel: 'chromium', downloadsPath:path.join(tmp,'downloads'), headless: true, viewport: {width: 1400, height: 1000},
      args: ['--load-extension=' + ext, '--disable-extensions-except=' + ext]
    });
    await testNotebook(ctx, content, url + '/?token=' + token);
  } finally {
    await ctx?.close();
    if (runtime?.server.exitCode === null) {
      const exited = once(runtime.server, 'exit');
      runtime.server.kill('SIGTERM');
      await exited;
    }
    await fs.rm(tmp, {recursive: true, force: true});
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
