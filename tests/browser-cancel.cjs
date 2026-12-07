// Run against the repository's local Colab sidebar fixture at port 8765.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict');

(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_BINARY||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  try{
    const page=await browser.newPage(),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    async function reset(scenario){
      await page.goto('http://127.0.0.1:8765/tests/ui.html');
      if(scenario)await page.locator('#scenario').selectOption(scenario);
    }
    const row=path=>page.locator('[data-path="'+path+'"] > .file-title-row');
    const zip=row('/content/demo.zip');
    async function action(row,name){
      await row.click({button:'right'});
      await page.getByRole('menuitem',{name,exact:true}).click();
    }
    const finished=()=>page.waitForFunction(()=>!document.querySelector('[data-cfz-progress]'));
    const cancel=row=>row.getByRole('button',{name:'Cancel action',exact:true});
    const opacity=button=>button.evaluate(el=>getComputedStyle(el).opacity);
    await reset();
    await zip.click();
    await zip.click({button:'right'});
    assert.equal(await page.getByRole('menuitem',{name:'Preview before extracting'}).count(),0);
    assert.equal(await page.locator('[data-cfz-zip-toggle],[data-cfz-zip-preview]').count(),0);
    assert.equal(await page.evaluate(()=>state.job),null);
    await page.getByRole('menuitem',{name:'Extract here',exact:true}).click();
    await page.waitForFunction(()=>state.job?.kind==='extract');await finished();
    console.log('PASS opening a ZIP menu starts no job, offers full extraction and has no inspector');

    for(const [scenario,entry,menu] of [
      ['extract-slow','/content/demo.zip','Extract here'],
      ['slow','/content/results','ZIP only'],
      ['download-slow','/content/results','ZIP and download'],
      ['details-slow','/content/results','Folder details']
    ]){
      await reset(scenario);const item=row(entry);
      await action(item,menu);await page.waitForFunction(()=>state.job);
      if(scenario==='download-slow')await item.getByRole('progressbar',{name:/Downloading/}).waitFor();
      const stop=menu==='Folder details'?cancel(page.getByRole('dialog')):cancel(item);
      const scope=menu==='Folder details'?page.getByRole('dialog').locator('.status-row'):item;
      await page.mouse.move(1,1);assert.equal(await opacity(stop),'0',menu);
      await scope.hover({position:{x:2,y:2}});assert.equal(await opacity(stop),'1',menu);
      assert.equal(await stop.locator('md-icon').textContent(),'cancel');
      if(menu==='Extract here'){
        await page.mouse.move(1,1);await page.keyboard.press('Tab');await stop.focus();
        assert.equal(await opacity(stop),'1');await page.keyboard.press('Enter');
      }else await stop.click();
      await finished();
      if(scenario!=='download-slow')assert.equal(await page.evaluate(()=>state.cancelled),true,menu);
      assert.equal(await page.getByRole('dialog').count(),0);
    }
    console.log('PASS row hover or keyboard reveals the cancel icon for extraction, compression, download and details');
    for(const [scenario,menu] of [['slow','Download selected as ZIP (2)'],['delete-slow','Delete selected items (2)']]){
      await reset(scenario);
      const a=row('/content/demo.zip'),b=row('/content/notes.txt');
      await a.click();const mac=await page.evaluate(()=>/Mac/i.test(navigator.userAgentData?.platform||navigator.platform));
      await b.click({modifiers:[mac?'Meta':'Control']});
      await action(a,menu);await page.waitForFunction(()=>state.job);
      await b.hover({position:{x:2,y:2}});
      assert.equal(await opacity(cancel(b)),'1');
      assert.equal(await opacity(cancel(a)),'0');
      await cancel(b).click();await finished();
      assert.equal(await page.evaluate(()=>state.cancelled),true);
      assert.equal(await page.evaluate(()=>state.deleted.size),0);
    }
    await reset('extract-slow');
    await action(zip,'Extract here');await page.waitForFunction(()=>state.job);
    await zip.evaluate(el=>el.closest('colab-file-view').remove());
    const toolbar=page.locator('.file-tree-buttons'),fallback=cancel(toolbar);
    await toolbar.hover();await fallback.waitFor();assert.equal(await opacity(fallback),'1');
    await fallback.click();await finished();assert.equal(await page.evaluate(()=>state.cancelled),true);
    assert.deepEqual(errors,[]);
    console.log('PASS X on the second selected row cancels grouped ZIP and grouped deletion');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
