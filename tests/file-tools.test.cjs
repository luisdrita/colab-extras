const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../src/file-tools.js'),'utf8');
function setup(saved='{}'){
  const stored=[],calls=[];
  const sandbox={...require('../src/core.cjs'),AbortController,Blob,setTimeout,clearTimeout,setStatus:()=>{},jobs:new Map(),localStorage:{getItem:()=>saved,setItem:(k,v)=>stored.push([k,JSON.parse(v)])},
    window:{addEventListener:()=>{}},location:{origin:'https://colab.research.google.com'}};
  vm.createContext(sandbox);vm.runInContext(source,sandbox);
  return {sandbox,stored,calls};
}
test('existing operation preferences survive without recording changes',()=>{
  const {sandbox,stored}=setup('{"overwrite":true,"managedDownloads":true,"ignored":123}');
  assert.equal(sandbox.preferencesRequest({action:'get'}).overwrite,true);
  const result=sandbox.preferencesRequest({action:'set',key:'overwrite',value:false});
  assert.equal(result.overwrite,false);assert.equal(result.managedDownloads,undefined);
  assert.deepEqual(stored[0][1],{overwrite:false});
  assert.throws(()=>sandbox.preferencesRequest({action:'set',key:'unknown',value:true}));
  sandbox.jobs.set('active',{});
  assert.throws(()=>sandbox.preferencesRequest({action:'set',key:'overwrite',value:true}),/active operation/);
});
test('malformed saved preferences use defaults',()=>{
  for(const saved of ['null','broken','{"overwrite":"false"}']){
    assert.equal(setup(saved).sandbox.preferencesRequest({action:'get'}).overwrite,false);
  }
});
test('managed downloads use the job id without a recovery result',async()=>{
  const {sandbox}=setup();const calls=[];
  Object.assign(sandbox,{bridgeDownload:async args=>{calls.push(args);return args.action==='download'?{id:42}:{state:'complete'};},
    request:async()=>new Response('zip'),encodePath:p=>p.slice(1),
    URL:{createObjectURL:()=> 'blob:test',revokeObjectURL:()=>{}},setTimeout:()=>{}});
  const job={id:'job-uuid',ctx:{kernel:{}},result:{size:3,archive:'/content/results.zip'}};
  await sandbox.managedDownload(job);
  assert.equal(calls[0].operation,job.id);assert.equal(job.downloadId,42);
});
function automaticDownload({permission=false,saved='{}',managedError=null,cancelled=false}={}){
  const {sandbox}=setup(saved),events=[],runtime={};
  const job={id:'job-uuid',ctx:{runtime,kernel:{runtime}},cancelled,result:{archive:'/content/results.zip'}};
  Object.assign(sandbox,{
    bridgeDownload:async(args,timeout)=>{
      events.push({permission:true,timeout});
      if(permission instanceof Error)throw permission;
      return {granted:permission};
    },
    assertRuntime:require('../src/core.cjs').assertRuntime,
    setStatus:(job,label)=>events.push({status:label}),
    managedDownload:async()=>{events.push({managed:true});if(managedError)throw managedError;},
    document:{querySelector:()=>({currentTree:{files:{getFile:async archive=>{
      events.push({archive});return {download:async progress=>{events.push({native:true});progress.update(1);}};
    }}}})}
  });
  return {sandbox,events,job};
}
test('ZIP download works without permission, irrespective of the previous tracking setting',async()=>{
  for(const previous of [undefined,false,true]){
    const {sandbox,events,job}=automaticDownload({saved:JSON.stringify({managedDownloads:previous})});
    await sandbox.downloadArchive(job);
    assert.equal(events.filter(e=>e.native).length,1);
    assert.equal(events.filter(e=>e.managed).length,0);
    assert.equal(events.find(e=>e.archive).archive,job.result.archive);
  }
});
test('an unavailable optional helper falls back to Colab download',async()=>{
  const {sandbox,events,job}=automaticDownload({permission:new Error('helper unavailable')});
  await sandbox.downloadArchive(job);
  assert.equal(events.filter(e=>e.native).length,1);
  assert.equal(events.find(e=>e.permission).timeout,1000);
});
test('permission already granted enables tracked downloads without a settings toggle',async()=>{
  const {sandbox,events,job}=automaticDownload({permission:true,saved:'{"managedDownloads":false}'});
  job.downloadPermission=sandbox.downloadPermission();
  await sandbox.downloadArchive(job);
  assert.equal(events.filter(e=>e.permission).length,1);
  assert.equal(events.filter(e=>e.managed).length,1);
  assert.equal(events.filter(e=>e.native).length,0);
});
test('an uncertain managed download response cannot create a duplicate native download',async()=>{
  const {sandbox,events,job}=automaticDownload({permission:true,managedError:new Error('response lost')});
  await assert.rejects(()=>sandbox.downloadArchive(job),/response lost/);
  assert.equal(events.filter(e=>e.managed).length,1);
  assert.equal(events.filter(e=>e.native).length,0);
});
test('cancelled ZIP download does not dispatch either download route',async()=>{
  const {sandbox,events,job}=automaticDownload({cancelled:true});
  await assert.rejects(()=>sandbox.downloadArchive(job),/Cancelled/);
  assert.equal(events.filter(e=>e.managed||e.native).length,0);
});
test('a missing helper times out quickly without preventing ordinary downloads',async()=>{
  const {sandbox}=setup();let timeout;
  Object.assign(sandbox,{
    crypto:require('node:crypto').webcrypto,
    setTimeout:(fn,ms)=>{timeout=ms;queueMicrotask(fn);return 1;},clearTimeout:()=>{},
    window:{addEventListener:()=>{},removeEventListener:()=>{},postMessage:()=>{}}
  });
  assert.equal(await sandbox.downloadPermission(),false);
  assert.equal(timeout,1000);
});
test('starting the generated bundle leaves native file APIs untouched and starts no history work',()=>{
  const callbacks=[],fetch=()=>{},write=()=>{};
  const files={write},xhr={fetch},kernel={runtime:{},getKernelXhr:()=>xhr};
  const sandbox={window:{colab:{global:{notebook:{getKernel:()=>kernel}}},addEventListener:()=>{}},
    document:{querySelector:q=>q==='colab-file-browser'?{currentTree:{files}}:null,
      querySelectorAll:()=>[],
      createElement:()=>({}),head:{append:()=>{}},body:{},addEventListener:()=>{}},
    MutationObserver:class{constructor(fn){callbacks.push(fn);}observe(){}},
    localStorage:{getItem:()=>null},setInterval:()=>{throw Error('Unexpected background polling');}};
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../extension/colab-zip.js'),'utf8'),sandbox);
  assert.equal(files.write,write);assert.equal(xhr.fetch,fetch);
  assert.equal(callbacks.length,1); // Menus, progress and selection; no history.
});

test('managed download waits for a terminal Chrome state and handles cancellation and interruption',async()=>{
  for(const mode of ['complete','cancel','interrupted']){
    const {sandbox}=setup(),calls=[];
    const job={id:'job',ctx:{kernel:{}},result:{size:3,archive:'/content/a.zip'}};
    let polls=0;
    Object.assign(sandbox,{
      bridgeDownload:async args=>{
        calls.push(args.action);
        if(args.action==='download')return {id:23};
        assert.equal(args.id,23);assert.equal(args.operation,'job');
        if(++polls===1||args.action==='cancelJobDownload')return {state:'in_progress'};
        return {state:mode==='complete'?'complete':'interrupted',error:'interrupted'};
      },
      request:async()=>new Response('zip'),encodePath:p=>p.slice(1),
      URL:{createObjectURL:()=> 'blob:test',revokeObjectURL:()=>{}},setTimeout:()=>{},
      sleep:async()=>{if(mode==='cancel')job.cancelled=true;}
    });
    if(mode==='complete')await sandbox.managedDownload(job);
    else await assert.rejects(sandbox.managedDownload(job),/interrupted/);
    assert.ok(polls>=2);
    assert.equal(calls.filter(c=>c==='download').length,1);
    assert.equal(calls.filter(c=>c==='cancelJobDownload').length,mode==='cancel'?1:0);
  }
});

test('a late Chrome handoff and a late status read are recovered without redownloading',async()=>{
  const {sandbox}=setup(),actions=[];
  const {webcrypto,createHash}=require('node:crypto');
  const job={id:'op',ctx:{kernel:{}},requireConfirmation:true,
    result:{archive:'/content/outputs.zip',size:3,sha256:createHash('sha256').update('zip').digest('hex')}};
  const Timeout=vm.runInContext('DownloadConfirmationTimeout',sandbox);
  Object.assign(sandbox,{crypto:webcrypto,readZipDownload:async()=>new Blob(['zip']),setTimeout:()=>{},
    URL:{createObjectURL:()=> 'blob:test',revokeObjectURL:()=>{}},
    sendDownloadRequest:async args=>{
      actions.push(args.action);
      assert.equal(args.operation,'op');assert.equal(args.expectedBytes,3);
      if(args.action==='download'||actions.length===3)throw new Timeout();
      if(args.action==='recoverDownload'){
        assert.equal(args.url,'blob:test');assert.equal(args.name,'outputs.zip');return {id:77};
      }
      assert.equal(args.id,77);return {state:'complete',verified:true};
    }
  });
  await sandbox.managedDownload(job);
  assert.equal(job.downloadId,77);assert.equal(job.downloadConfirmed,true);
  assert.deepEqual(actions,['download','recoverDownload','downloadState','downloadState']);
});
test('confirmation recovery stops after one recheck and never retries a rejection',async()=>{
  const {sandbox}=setup();
  const Timeout=vm.runInContext('DownloadConfirmationTimeout',sandbox);
  for(const [action,error,count] of [['download',new Timeout(),2],['downloadState',new Timeout(),2],
      ['downloadState',Error('wrong size'),1],['cancelJobDownload',new Timeout(),1]]){
    let attempts=0;
    sandbox.sendDownloadRequest=async()=>{attempts++;throw error;};
    await assert.rejects(sandbox.bridgeDownload({action,expectedBytes:3}));
    assert.equal(attempts,count);
  }
});
test('cancelling a managed transfer aborts the ZIP body before Chrome receives it',async()=>{
  const {sandbox}=setup();
  let reading,dispatches=0;
  const started=new Promise(resolve=>{reading=resolve;});
  Object.assign(sandbox,{encodePath:path=>path.slice(1),bridgeDownload:async()=>{dispatches++;},
    request:async(ctx,url,method,body,signal)=>({body:{getReader:()=>({read:()=>new Promise((resolve,reject)=>{
      signal.addEventListener('abort',()=>reject(signal.reason),{once:true});reading();
    })})}})});
  const job={ctx:{kernel:{}},result:{size:3,archive:'/content/large.zip'}};
  const transfer=sandbox.managedDownload(job);
  await started;job.cancelled=true;job.transfer.abort();
  await assert.rejects(transfer,{name:'AbortError'});assert.equal(dispatches,0);
});

test('tracked ZIP renews the inactivity timer only for data and rejects stalled proxies that ignore abort',async()=>{
  const {sandbox}=setup();
  let expire,resets=0,read=0,waiting;
  const stalled=new Promise(resolve=>{waiting=resolve;});
  Object.assign(sandbox,{
    setTimeout:(fn,ms)=>{assert.equal(ms,30000);resets++;expire=fn;return resets;},clearTimeout:()=>{},
    request:async(ctx,path,method,body,signal,timeout)=>{
      assert.equal(timeout,null);
      return {body:{getReader:()=>({read:async()=>{
        if(++read<=3)return {value:new Uint8Array(read===2?0:1)};
        waiting();return new Promise(()=>{});
      }})}};
    }
  });
  const job={ctx:{},result:{size:3,archive:'/content/slow.zip'}};
  const transfer=sandbox.readZipDownload(job);
  await stalled;
  assert.equal(resets,3);
  expire();
  await assert.rejects(transfer,/No ZIP data arrived for 30 seconds/);
  assert.equal(job.transfer,null);
});

test('a short or unexpectedly growing ZIP never reaches Chrome',async()=>{
  for(const length of [2,4]){
    const {sandbox}=setup();
    sandbox.request=async()=>new Response(new Uint8Array(length));
    const job={ctx:{},result:{size:3,archive:'/content/changed.zip'}};
    await assert.rejects(sandbox.managedDownload(job),/Incomplete ZIP|size changed/);
  }
});

test('silent Colab or tracked download cannot hold the action lock after cancellation',async()=>{
  for(const tracked of [false,true]){
    const {sandbox,job}=automaticDownload({permission:tracked});
    let expire,begin;
    const waiting=new Promise(resolve=>{begin=resolve;});
    const silent=()=>{begin();return new Promise(()=>{});};
    Object.assign(sandbox,{
      cancellationGraceMs:15000,
      setTimeout:(fn,ms)=>{assert.equal(ms,15000);expire=fn;},
      document:{querySelector:()=>({currentTree:{files:{getFile:async()=>({download:silent})}}})},
      managedDownload:silent
    });
    const transfer=sandbox.downloadArchive(job);
    await waiting;
    job.cancelled=true;
    job.watchDownloadCancel();
    expire();
    await assert.rejects(transfer,/cancellation was not confirmed/);
    assert.ok(job.downloadUnconfirmed);
    assert.equal(job.watchDownloadCancel,null);
  }
});
