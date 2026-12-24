const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../src/run-all.js'),'utf8');

function fixture(){
  let time=10000,steps=[],seconds=new Set();
  const outputs={currentOutput:{messageId:'old',info:{status:'ok'}},executionState:'none',hasError:()=>false};
  const cell={getType:()=>'code',getModel:()=>({getText:()=>cell.text,outputs}),text:'print(1)',executionStateChangeTime:1};
  const connection={getKernelId:()=>'id',getKernelSessionId:()=>'session',getState:()=>'idle'};
  const runtime={kind:'gce',sessionId:'hosted-id'};
  const kernel={connection,runtime,isConnected:()=>true,isBusy:()=>false,
    getEndpoint:()=>({getManagedEndpoint:()=>'test-endpoint'}),
    unassignCurrentVm:async options=>{assert.equal(options.skipConfirm,true);steps.push('release');}};
  const notebook={getKernel:()=>kernel,getCells:()=>[cell],isExecuting:()=>false,busyCellIds:new Set(),
    executionQueue:{length:()=>0},reconnectQueue:{length:()=>0}};
  const sandbox={jobs:new Map(),document:{querySelector:()=>null,addEventListener(){}},
    window:{colab:{global:{notebook}},addEventListener(){}},
    Date:{now:()=>time},performance:{now:()=>time},sleep:async ms=>{
      time+=ms;
      if(time>135000)throw Error('test timeout');
      sandbox.onTick?.(time-10000);
    },
    syncProgressFallback:job=>{if(job.countdownSeconds!=null)seconds.add(job.countdownSeconds);},
    finishRuntimeWork:async()=>{steps.push('cleanup');return '';},
    bridgeDownload:async key=>{
      assert.equal(key.operation,'op');assert.equal(key.id,10);assert.equal(key.expectedBytes,111);
      steps.push('verify-download');return {state:'complete',verified:true};
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(source+`
    runControl={input:{checked:true},caption:{},note:{},holder:{isConnected:true}};
    outputWorker=async(job,mode)=>{if(mode!=='verify')throw Error('wrong phase');record(mode);};
  `,sandbox);
  sandbox.record=step=>steps.push(step);
  const job={notebook,ctx:{kernel,runtime},session:runtime.sessionId,kindAtStart:'gce',kernelId:'id',kernelSession:'session',connection,
    id:'op',downloadId:10,downloadConfirmed:true,result:{size:111},armedAt:time,members:new Map()};
  sandbox.observeRun(job);
  const finish=()=>{
    outputs.currentOutput={messageId:'new',info:{status:'ok'},executionStartTime:time};
    cell.executionStateChangeTime=time;
  };
  return {sandbox,job,notebook,kernel,cell,outputs,steps,seconds,finish,elapsed:()=>time-10000,
    release:()=>sandbox.disconnectAfterDownload(job),
    wait:()=>sandbox.waitForRun(job)};
}
test('the 10 seconds run before ZIP creation, with no second countdown after download',async()=>{
  const f=fixture();f.finish();await f.wait();
  assert.equal(f.elapsed(),10000);
  assert.deepEqual([...f.seconds],Array.from({length:11},(_,i)=>10-i));
  assert.deepEqual(f.steps,[]);
  await f.release();
  assert.equal(f.elapsed(),10000);
  assert.deepEqual(f.steps,['verify','cleanup','verify-download','release']);
});
test('the deadline uses the cell completion time, even when observation is delayed',async()=>{
  const f=fixture();
  f.sandbox.onTick=ms=>{
    if(ms===250){
      f.outputs.currentOutput={messageId:'quick',executionStartTime:10010,info:{status:'ok'}};
      f.cell.executionStateChangeTime=10050;
    }
  };
  await f.wait();
  assert.equal(f.elapsed(),10050);
  assert.equal(f.job.countdownSeconds,0);
});
test('the first worker waits until zero, followed by download, verification and release',async()=>{
  const f=fixture(),calls=[];
  const bridge=f.sandbox.bridgeDownload;
  Object.assign(f.sandbox,{
    crypto:{randomUUID:()=>'op'},context:()=>f.job.ctx,addMenuItems:()=>{},setTimeout:()=>{},
    bridgeDownload:async key=>key.action==='permission'?{granted:true}:bridge(key),
    onTick:elapsed=>{if(elapsed===500)f.finish();},
    outputWorker:async(job,mode)=>{
      calls.push([mode,f.elapsed(),job.countdownSeconds]);
      return {files:2,size:111,archive:'/content/outputs.zip',sha256:'a'.repeat(64)};
    },
    validateArchive:()=>{},zipDownloadLimit:1000,
    downloadArchive:async job=>{
      calls.push(['download',f.elapsed()]);
      job.downloadConfirmed=true;job.downloadId=10;
    }
  });
  await f.sandbox.collectAfterRun();
  assert.deepEqual(calls,[['outputs',10500,0],['download',10500],['verify',10500,0]]);
  assert.deepEqual(f.steps,['cleanup','verify-download','release']);
  assert.equal(f.sandbox.jobs.size,0);
});
test('repeating the same cell replaces the old countdown with a full 10 seconds',async()=>{
  const f=fixture();f.finish();
  f.sandbox.onTick=ms=>{
    if(ms===7500){
      f.outputs.currentOutput={messageId:'again',executionStartTime:17500};
      f.cell.executionStateChangeTime=17500;f.outputs.executionState='running';
    }
    if(ms===10500){
      f.cell.executionStateChangeTime=20500;f.outputs.executionState='none';
      f.outputs.currentOutput.info={status:'ok'};
    }
  };
  await f.wait();
  assert.equal(f.elapsed(),20500);
  assert.equal(f.job.startedAt,10000);
});
test('unchecking or pressing X before zero blocks archive creation and release',async()=>{
  for(const ms of [500,9750]){
    const f=fixture();f.finish();
    f.sandbox.onTick=elapsed=>{if(elapsed===ms)f.job.cancelled=true;};
    await assert.rejects(f.wait(),/cancelled/);
    assert.equal(f.elapsed(),ms);
    assert.ok(!f.seconds.has(0));
    assert.deepEqual(f.steps,[]);
  }
});
test('a late temporary folder reply is checked, and only a missing folder gets one retry',async()=>{
  for(const mode of ['created','missing','occupied','denied','cancelled','silent']){
    const f=fixture();f.finish();await f.wait();
    const requests=[];
    f.job.dir='/content/.colab-folder-zip-unique';
    f.kernel.getKernelXhr=()=>({fresh:true});
    f.sandbox.encodePath=p=>p.slice(1);
    f.sandbox.request=async(ctx,path,method='GET')=>{
      assert.equal(ctx.xhr.fresh,true);
      assert.match(path,/^\/api\/contents\/content\/.colab-folder-zip-unique(\?content=1)?$/);
      requests.push(method);
      if(requests.length===1||mode==='silent')throw Error('signal timed out');
      if(method==='GET'){
        if(mode==='denied')throw Object.assign(Error('forbidden'),{status:403});
        if(mode==='cancelled')f.job.cancelled=true;
        if(mode==='missing'||mode==='cancelled')throw Object.assign(Error('missing'),{status:404});
        return {json:async()=>({type:'directory',content:mode==='occupied'?[{name:'existing'}]:[]})};
      }
    };
    const prepare=f.sandbox.prepareOutputDirectory(f.job);
    if(['created','missing'].includes(mode)){
      await prepare;
      assert.equal(f.job.created,true);
    }else{
      await assert.rejects(prepare);
      assert.ok(!f.job.created);
    }
    assert.deepEqual(requests,mode==='missing'?['PUT','GET','PUT']:['PUT','GET']);
  }
});
test('a stale, skipped, errored or interrupted cell can never count as a successful run',async()=>{
  for(const kind of ['stale','error','abort','noReply','priorId','traceback','failed','skipped']){
    const f=fixture();
    if(kind!=='stale')f.finish();
    else f.cell.executionStateChangeTime=10000;
    const out=f.outputs.currentOutput;
    if(kind==='error'||kind==='abort')out.info.status=kind;
    if(kind==='noReply')delete out.info;
    if(kind==='priorId')out.messageId='old';
    if(kind==='traceback')f.outputs.hasError=()=>true;
    if(kind==='failed')f.cell.lastExecutionFailed=true;
    if(kind==='skipped')f.outputs.currentOutput=null;
    await assert.rejects(f.wait(),/failed|skipped/);
    assert.deepEqual(f.steps,[]);
  }
});
test('the idle interval starts only after the pending queue drains',async()=>{
  const f=fixture();
  f.notebook.executionQueue.length=()=>f.elapsed()<2500?1:0;
  f.sandbox.onTick=ms=>{if(ms===2500)f.finish();};
  await f.wait();
  assert.equal(f.elapsed(),12500);
});
test('checking mid-cell follows the same message and includes its original start',async()=>{
  const f=fixture();
  f.job.observed=null;
  f.cell.executionStateChangeTime=5000;
  f.outputs.executionState='running';
  f.outputs.currentOutput={messageId:'in-flight',executionStartTime:5000};
  f.sandbox.onTick=ms=>{
    if(ms===2000){
      f.outputs.currentOutput.info={status:'ok'};
      f.outputs.executionState='none';
      f.cell.executionStateChangeTime=12000;
    }
  };
  await f.wait();
  assert.equal(f.job.startedAt,5000);
  assert.equal(f.elapsed(),12000);
  await f.release();
  assert.equal(f.steps.at(-1),'release');
});
test('a pending cell skipped with a stale ok reply blocks release',async()=>{
  const f=fixture();
  f.job.observed=null;
  f.outputs.executionState='pending';
  f.sandbox.onTick=()=>{f.outputs.executionState='none';};
  await assert.rejects(f.wait(),/skipped/);
});
test('checking during a queue includes consecutive earlier results up to the last idle interval',()=>{
  const f=fixture();
  const done=(start,change,status='ok')=>({
    cell:{getModel:()=>({getText:()=>'run()',outputs:{hasError:()=>false}})},
    id:String(start),output:{executionStartTime:start,info:{status}},state:'none',change
  });
  f.job.startedAt=9700;
  f.sandbox.includeEarlierCells(f.job,[done(100,299,'error'),done(9000,9680),done(5000,8999)]);
  assert.equal(f.job.startedAt,5000);
  assert.equal(f.job.members.size,2);
  assert.throws(()=>f.sandbox.includeEarlierCells(f.job,[done(2000,4999,'error')]),/failed/);
});
test('a new cell queued during the countdown must finish successfully too',async()=>{
  const f=fixture();f.finish();
  const output={executionState:'pending',hasError:()=>false};
  const cell={getType:()=>'code',getModel:()=>({getText:()=>'second()',outputs:output}),executionStateChangeTime:10750};
  f.sandbox.onTick=ms=>{
    if(ms===750)f.notebook.getCells=()=>[f.cell,cell];
    if(ms===1250){
      output.executionState='none';
      output.currentOutput={messageId:'second',executionStartTime:10950,info:{status:'error'}};
    }
  };
  await assert.rejects(f.wait(),/failed/);
  assert.equal(f.job.members.size,2);
});
test('armed idle notebooks wait for real work, even over a minute later',async()=>{
  const f=fixture();
  f.sandbox.onTick=ms=>{if(ms===65000)f.finish();};
  await f.wait();
  assert.equal(f.elapsed(),75000);
  assert.equal(f.job.members.size,1);
});
test('cancellation while waiting never triggers collection',async()=>{
  const f=fixture();
  f.sandbox.onTick=ms=>{if(ms===2500)f.job.cancelled=true;};
  await assert.rejects(f.wait(),/cancelled/);
  assert.equal(f.job.members.size,0);
});
test('runtime replacement, new work, cancellation, missing confirmation or changed files block release',async()=>{
  for(const mutate of [
    f=>f.job.cancelled=true,
    f=>f.kernel.connection={},
    f=>f.kernel.runtime.sessionId='other',
    f=>f.kernel.isConnected=()=>false,
    f=>f.notebook.busyCellIds.add('pending'),
    f=>f.notebook.isExecuting=()=>true,
    f=>f.notebook.reconnectQueue.length=()=>1,
    f=>f.cell.text='new code',
    f=>f.cell.executionStateChangeTime++,
    f=>f.outputs.currentOutput.info.status='error',
    f=>f.job.downloadConfirmed=false,
    f=>f.job.downloadId=undefined,
    f=>f.sandbox.outputWorker=async()=>{throw Error('changed');},
    f=>f.sandbox.bridgeDownload=async()=>({state:'complete'}),
    f=>f.sandbox.bridgeDownload=async()=>({state:'interrupted',verified:true}),
    f=>f.sandbox.bridgeDownload=async()=>{f.job.cancelled=true;return {state:'complete',verified:true};},
    f=>f.sandbox.bridgeDownload=async()=>{f.kernel.isBusy=()=>true;return {state:'complete',verified:true};},
  ]){
    const f=fixture();f.finish();await f.wait();mutate(f);
    await assert.rejects(f.release());
    assert.ok(!f.steps.includes('release'));
  }
});
