// One check watches the current or next batch. Colab owns all execution controls.
const zipCountdownSeconds=10;
const runAllLabel='ZIP, download & disconnect';
const runAllHint='Check before or during a run. '+zipCountdownSeconds+' seconds after the last cell succeeds, ZIP and download files created or changed in /content since the run began. Disconnect only after Chrome confirms the download. Releasing a hosted runtime deletes all its local files and variables.';
let runControl, outputRun;

function runMessage(label, detail=''){
  if(!runControl)return;
  const {caption,note}=runControl;
  if(caption.textContent!==label)caption.textContent=label;
  if(note.textContent!==detail)note.textContent=detail;
  note.hidden=!detail;
}
function stopOutputRun(reason){
  if(runControl)runControl.input.checked=false;
  if(outputRun){
    outputRun.stopReason=reason;
    cancelJob(outputRun.path,outputRun);
    outputRun.cancelled=true;
  }
}
// Keep the checkbox mounted as the one-shot run state. The indicator takes
// its exact place, even when Colab closes or rebuilds the Files sidebar.
function syncRunProgress(job){
  if(job!==outputRun||job.finished)return;
  const {input,slot}=runControl;
  const seconds=job.cancelled||job.finalizing?null:job.countdownSeconds??null;
  const label=job.cancelled?'Cancelling…':seconds===null?job.phase||job.status?.label||runAllLabel:
    'Zipping outputs in '+seconds+'s. Click to cancel '+runAllLabel+'.';
  if(!job.runProgress){
    job.runProgress=createProgress(label,()=>{
      if(job===outputRun&&!job.releaseRequested)stopOutputRun('Automation cancelled.');
    },false);
    // A pointer left over the checkbox should not immediately cover the
    // countdown with the X. Reveal it on intentional hover or keyboard focus.
    const ring=job.runProgress.element;
    ring.addEventListener('pointermove',()=>ring.removeAttribute('data-wait-hover'));
    ring.addEventListener('pointerleave',()=>ring.removeAttribute('data-wait-hover'));
  }
  const progress=job.runProgress;
  progress.update(label,seconds===null?null:seconds/zipCountdownSeconds,
    !job.cancelled&&!job.releaseRequested,'Cancel '+runAllLabel,seconds);
  progress.element.title=label;
  if(progress.element.parentNode!==slot){
    progress.element.toggleAttribute('data-wait-hover',input.matches(':hover'));
    input.hidden=true;
    slot.append(progress.element);
  }
}
function restoreRunCheckbox(job){
  job.runProgress?.element.remove();
  runControl.input.hidden=false;
}
function syncRunAllControl(){
  const button=document.querySelector('colab-notebook-toolbar-run-button');
  if(!button||button.nextElementSibling===runControl?.holder)return;
  if(!runControl){
    const holder=document.createElement('span'),label=document.createElement('label');
    const slot=document.createElement('span'),input=document.createElement('input'),note=document.createElement('span');
    holder.dataset.cfzRunAll='';
    holder.style.cssText='display:inline-flex;position:relative;align-items:center;margin:0 9px 0 5px;flex-shrink:0;gap:12px;height:32px;padding:0 10px;border-radius:16px';
    slot.style.cssText='display:inline-flex;align-items:center;justify-content:center;flex:0 0 16px;width:16px;height:28px';
    input.type='checkbox';input.autocomplete='off';
    input.id='cfz-run-outputs';label.htmlFor=input.id;
    input.setAttribute('aria-label',runAllLabel+' after running cells finish');
    input.style.cssText='margin:0;accent-color:var(--colab-primary-color,#1a73e8);cursor:pointer;width:16px;height:16px';
    label.style.cssText='display:inline-flex;align-items:center;height:32px;font:500 14px/20px "Google Sans Text","Google Sans",Noto,sans-serif;color:inherit;cursor:pointer;white-space:nowrap';
    holder.addEventListener('mouseenter',()=>holder.style.background='color-mix(in srgb,currentColor 8%,transparent)');
    holder.addEventListener('mouseleave',()=>holder.style.background='');
    label.title=runAllHint;
    note.setAttribute('role','status');
    note.style.cssText='position:absolute;top:100%;left:0;z-index:101;width:300px;max-width:45vw;white-space:normal;overflow-wrap:anywhere;padding:9px 12px;border-radius:8px;box-shadow:0 2px 8px #0003;background:var(--colab-primary-surface-color,#fff);color:var(--colab-primary-text-color,#202124);font:400 13px/18px "Google Sans Text","Google Sans",Noto,sans-serif';
    note.addEventListener('click',()=>note.hidden=true);
    slot.append(input);holder.append(slot,label,note);
    runControl={holder,slot,input,caption:label,note};
    runMessage(runAllLabel);
    input.addEventListener('change',event=>{
      if(!event.isTrusted||!input.checked||outputRun){
        stopOutputRun('Automatic disconnect cancelled.');
        runMessage(runAllLabel);
        return;
      }
      void collectAfterRun();
    });
  }
  button.after(runControl.holder);
}
function runProblem(message){
  runControl.input.checked=false;
  runMessage(runAllLabel,message);
  const note=runControl.note;
  setTimeout(()=>{if(!outputRun&&note.textContent===message)note.hidden=true;},14000);
}
function checkRunSupport({kernel,runtime}){
  if(!kernel.isConnected?.()||!kernel.connection||!runtime.sessionId)throw new Error('Connect to a Colab runtime first.');
  if(runtime.kind==='gce'&&kernel.getEndpoint?.()?.getManagedEndpoint?.()&&typeof kernel.unassignCurrentVm==='function')return;
  if(runtime.kind==='local'&&kernel.localTunnel?.buildWebSocketUrl&&typeof kernel.disconnect==='function')return;
  throw new Error('Use a hosted Colab runtime or a compatible local Jupyter runtime.');
}
function checkRunSession(job){
  if(job.cancelled||!runControl.input.checked)throw new Error(job.stopReason||'Automatic disconnect cancelled.');
  const {kernel,runtime}=job.ctx;
  if(window.colab?.global?.notebook!==job.notebook||job.notebook.getKernel()!==kernel||
     kernel.runtime!==runtime||runtime.kind!==job.kindAtStart||runtime.sessionId!==job.session||kernel.connection!==job.connection||
     !kernel.isConnected()||job.connection.getKernelId()!==job.kernelId||
     job.connection.getKernelSessionId()!==job.kernelSession||!runControl.holder.isConnected)
    throw new Error('The notebook or runtime changed.');
}
function runBusy(notebook){
  return notebook.isExecuting()||notebook.busyCellIds.size!==0||
    notebook.executionQueue.length()!==0||notebook.reconnectQueue.length()!==0||notebook.isAgentExecuting?.();
}
function runCells(notebook,withSource=false){
  return notebook.getCells().filter(cell=>cell.getType()==='code').map(cell=>{
    const model=cell.getModel(),output=model.outputs.currentOutput;
    return {cell,source:withSource?model.getText():undefined,output,id:output?.messageId,
      state:model.outputs.executionState,change:cell.executionStateChangeTime};
  });
}
function successfulCell({cell,output,state,id}){
  return state==='none'&&typeof id==='string'&&id.length>0&&output?.info?.status==='ok'&&
    !cell.lastExecutionFailed&&!cell.getModel().outputs.hasError();
}
function checkRunCells(job){
  checkRunSession(job);
  const cells=runCells(job.notebook,true);
  if(!job.completed||runBusy(job.notebook)||cells.length!==job.completed.length||
     cells.some((entry,i)=>{
       const last=job.completed[i];
       return ['cell','source','change','output','id','state'].some(k=>entry[k]!==last[k])||
         (job.members.has(entry.cell)&&!successfulCell(entry));
     }))throw new Error('Execution or code changed after the run.');
}
function idleKernel(job){
  return !job.ctx.kernel.isBusy()&&['idle','connected'].includes(job.connection.getState());
}
// A user may tick halfway through a queue. Follow back-to-back executions
// in this tab, allowing up to a second between adjacent cells.
// Imported notebook results have no live execution change time or message ID.
function includeEarlierCells(job,cells){
  const finished=cells.filter(c=>c.state==='none'&&c.id&&c.change>0&&c.output?.executionStartTime>0);
  for(const entry of finished.sort((a,b)=>b.change-a.change)){
    const start=entry.output.executionStartTime;
    if(entry.change<job.startedAt-1000)break;
    if(start>=job.startedAt||entry.change<start)continue;
    if(!successfulCell(entry))throw new Error('A cell in this run failed or was interrupted.');
    job.members.set(entry.cell,{source:entry.cell.getModel().getText(),id:entry.id,start});
    job.startedAt=start;
  }
}
function observeRun(job){
  const cells=runCells(job.notebook),previous=job.observed;
  job.observed=new Map(cells.map(entry=>[entry.cell,entry]));
  for(const cell of job.members.keys())
    if(!job.observed.has(cell))throw new Error('A participating code cell was removed.');
  let changed=false,active=false;
  for(const entry of cells){
    const {cell,state,output,id,change}=entry,prior=previous?.get(cell);
    const queued=state==='running'||state==='pending';
    active ||= queued;
    // The entire reply for a quick cell may arrive between two observations.
    // Saved output restored on opening a notebook is never a new execution.
    const transition=prior ? change!==prior.change||id!==prior.id :
      previous&&change>=job.armedAt&&output?.executionStartTime>=job.armedAt;
    let member=job.members.get(cell);
    if(!queued&&!member&&!(transition&&change>=job.armedAt))continue;
    const source=member?.source??cell.getModel().getText();
    if(!member&&!source.trim())continue;
    if(member?.id&&prior?.state==='none'&&transition&&(queued||id!==member.id)){
      // Re-running a completed cell during the countdown needs a fresh reply.
      member.oldId=member.id;
      member.id=member.start=undefined;
    }
    if(!member){
      // A pending cell can still display the result of its *previous* run.
      // An already running cell has the message ID we want to follow.
      member={source,oldId:prior?.id??(state==='pending'?id:undefined)};
      job.members.set(cell,member);
      changed=true;
    }
    if(transition){
      changed=true;
      if(member.source!==cell.getModel().getText())throw new Error('A participating code cell changed.');
    }
    if(state==='pending')continue;
    if(member.id&&id!==member.id)throw new Error('A running cell was restarted or cleared.');
    if(id&&id!==member.oldId){
      member.id=id;
      const start=output.executionStartTime;
      if(Number.isFinite(start)&&start>0&&start<=Date.now()){
        member.start=start;
        job.startedAt=Math.min(job.startedAt??start,start);
      }
      if(output.info?.status&&output.info.status!=='ok')
        throw new Error('A cell failed or was interrupted.');
    }
  }
  if(!previous&&active&&job.startedAt)includeEarlierCells(job,cells);
  return {changed,active};
}
function beginZipCountdown(job){
  const ids=new Set();
  let finishedAt=0;
  for(const [cell,member] of job.members){
    const entry=job.observed.get(cell);
    if(member.source!==cell.getModel().getText())throw new Error('A participating code cell changed.');
    if(!member.id||!member.start||member.id!==entry.id||ids.has(member.id)||!successfulCell(entry))
      throw new Error('A cell failed, was skipped or did not finish successfully.');
    ids.add(member.id);
    if(Number.isFinite(entry.change))finishedAt=Math.max(finishedAt,entry.change);
  }
  if(!job.startedAt)throw new Error('Could not confirm when execution started.');
  if(jobs.size&&!jobs.has(job.path))throw new Error('Another file operation is active.');
  jobs.set(job.path,job);
  // Colab records the transition to "none" in wall-clock milliseconds.
  // Subtract observation latency once, then use a monotonic deadline.
  const now=Date.now();
  const elapsed=finishedAt>=job.armedAt&&finishedAt<=now?now-finishedAt:0;
  job.zipDeadline=performance.now()+zipCountdownSeconds*1000-elapsed;
  job.completed=runCells(job.notebook,true);
}
async function waitForRun(job){
  const kernel=job.ctx.kernel;
  let timer,wake,settlingUntil=0;
  // Colab fires the completion event just before updating the cell and
  // queue. Read them on the next task. Poll as a fallback for missed events.
  const onExecution=event=>{
    // Colab may clear the queue a few tasks after the reply. Recheck
    // promptly during that transition without polling fast during training.
    settlingUntil=event.type==='cell_execution_completed'?performance.now()+250:0;
    if(!wake)return;
    clearTimeout(timer);
    timer=setTimeout(wake,0);
    wake=null;
  };
  const events=['cell_execution_completed','kernel_started_execution'];
  const listen=kernel.addEventListener&&kernel.removeEventListener;
  try{
    if(listen)for(const event of events)kernel.addEventListener(event,onExecution);
    while(true){
      checkRunSession(job);
      if(job.permissionError)throw new Error(job.permissionError);
      const {active,changed}=observeRun(job);
      let delay=250;
      if(active||runBusy(job.notebook)){
        if(performance.now()<settlingUntil)delay=8;
        if(job.completed){
          job.completed=null;
          job.countdownSeconds=null;
          jobs.delete(job.path);
          restoreRunCheckbox(job);
          runMessage(runAllLabel);
        }
      }else if(job.members.size){
        if(!job.completed||changed)beginZipCountdown(job);
        else checkRunCells(job);
        const remaining=Math.max(0,job.zipDeadline-performance.now());
        job.countdownSeconds=Math.ceil(remaining/1000);
        syncProgressFallback(job);
        runMessage(runAllLabel);
        if(!remaining&&idleKernel(job)){
          job.observed=null;
          return;
        }
        if(remaining)delay=Math.min(delay,remaining%1000||1000);
      }
      if(listen)await new Promise(resolve=>{wake=resolve;timer=setTimeout(resolve,delay);});
      else await sleep(delay);
    }
  }finally{
    if(listen){
      clearTimeout(timer);
      for(const event of events)kernel.removeEventListener(event,onExecution);
    }
  }
}

async function prepareOutputDirectory(job){
  const {ctx,dir}=job;
  const path='/api/contents/'+encodePath(dir);
  const refresh=()=>{
    checkRunCells(job);
    if(!idleKernel(job))throw new Error('The runtime is busy.');
    // The checkbox may have been armed hours before the first file request.
    ctx.xhr=ctx.kernel.getKernelXhr();
  };
  refresh();
  try{
    await request(ctx,path,'PUT',{type:'directory'});
  }catch(error){
    if(error.name!=='TimeoutError'&&!/timed out/i.test(error.message))throw error;
    refresh();
    // A timed-out PUT may already have succeeded. Check the original random
    // staging path, and retry creation once only if Colab reports it missing.
    const listing=await request(ctx,path+'?content=1').catch(error=>{
      if(error.status!==404)throw error;
      return null;
    });
    if(listing){
      const data=await listing.json();
      if(data.type!=='directory'||!Array.isArray(data.content)||data.content.length)
        throw new Error('Cannot confirm the temporary output folder.');
    }else{
      refresh();
      await request(ctx,path,'PUT',{type:'directory'});
    }
  }
  job.created=true;
  checkRunCells(job);
}
async function outputWorker(job,mode,expected){
  const {ctx,dir}=job;
  checkRunCells(job);
  if(!job.created){
    await prepareOutputDirectory(job);
  }else{
    // Do not mistake a previous phase's successful status for a fresh result.
    await request(ctx,'/api/contents/'+encodePath(dir+'/status.json'),'DELETE');
  }
  await stageFile(job,'archive.py',archiveSource);
  // Anchor the selection to the runtime's clock, even if the user's clock
  // differs. Include files written before the checkbox was ticked.
  if(mode==='outputs'){
    const elapsed=Math.ceil(Date.now()-job.startedAt);
    if(!Number.isSafeInteger(elapsed)||elapsed<0)throw new Error('Invalid execution time.');
    expected=String(elapsed);
  }
  job.terminal=await openTerminal(ctx,true);
  try{
    checkRunCells(job);
    const path=ctx.runtime.kind==='local'?dir.slice(1):dir;
    job.started=true;job.settled=false;
    job.terminal.send(`python3 -I -B ${quote(path+'/archive.py')} --${mode} ${quote(path)} ${quote(expected||'')}\n`);
    let lastUpdate=performance.now(),elapsed;
    for await(const result of archiveJobStatuses(job)){
      if(['scanning','compressing','saving'].includes(result.state)){
        if(result.elapsed!==elapsed){elapsed=result.elapsed;lastUpdate=performance.now();}
        if(!job.cancelled&&performance.now()-lastUpdate>90000)
          stopOutputRun('No output worker progress for 90 seconds. Check the runtime.');
        continue;
      }
      job.settled=true;
      if(result.state==='error'||result.state==='cancelled')throw new Error(result.error||'Output collection stopped.');
      if(result.state!==({outputs:'ready',verify:'verified'})[mode]||
         !/^[a-f0-9]{64}$/.test(result.fingerprint)||(mode==='verify'&&result.fingerprint!==expected))
        throw new Error('Unconfirmed output inventory.');
      return result;
    }
    throw new Error('Output collection did not finish.');
  }finally{
    await job.terminal.close();
    job.terminal=null;
  }
}
async function disconnectAfterDownload(job){
  if(!job.downloadConfirmed||!Number.isInteger(job.downloadId))throw new Error('Chrome did not confirm the ZIP.');
  checkRunCells(job);
  job.phase='Checking ZIP…';
  syncProgressFallback(job);
  runMessage(job.phase);
  await outputWorker(job,'verify',job.result.fingerprint);
  const warning=await finishRuntimeWork(job);
  job.cleaned=true;
  if(warning)throw new Error(warning);
  const status=await bridgeDownload({action:'downloadState',operation:job.id,id:job.downloadId,expectedBytes:job.result.size});
  if(status?.state!=='complete'||status.verified!==true)throw new Error('Chrome could not reconfirm the ZIP.');
  // No asynchronous gap between the last session and cell checks and release.
  checkRunCells(job);
  checkRunSupport(job.ctx);
  if(!idleKernel(job))throw new Error('The runtime is busy.');
  const {kernel,runtime}=job.ctx;
  job.releaseRequested=true;
  runControl.input.disabled=true;
  job.phase='Disconnecting…';
  runMessage(job.phase);
  syncProgressFallback(job);
  if(runtime.kind==='gce')await kernel.unassignCurrentVm({skipConfirm:true});
  else kernel.disconnect(true);
}
async function collectAfterRun(){
  let job,problem='';
  try{
    const ctx=context(),notebook=window.colab.global.notebook,connection=ctx.kernel.connection;
    checkRunSupport(ctx);
    const id=crypto.randomUUID(),dir='/content/.colab-folder-zip-'+id;
    job={id,dir,path:dir,kind:'outputs',ctx,notebook,members:new Map(),armedAt:Date.now(),
      connection,session:ctx.runtime.sessionId,kindAtStart:ctx.runtime.kind,
      kernelId:connection.getKernelId(),kernelSession:connection.getKernelSessionId(),requireConfirmation:true};
    outputRun=job;
    runMessage(runAllLabel,runAllHint+' Uncheck to cancel.');
    setTimeout(()=>{if(outputRun===job)runControl.note.hidden=true;},6000);
    // Start watching synchronously, including while Chrome starts the worker.
    const permission=bridgeDownload({action:'permission'},15000).then(
      result=>result.granted===true?'':'Choose “Enable optional download tracking” in the Colab Extras popup first.',
      ()=>'Chrome did not respond to the download check. Try again.'
    ).then(problem=>job.permissionError=problem);
    await waitForRun(job);
    if(await permission)throw new Error(job.permissionError);
    job.downloadPermission=true;
    checkRunCells(job);
    if(!idleKernel(job))throw new Error('The runtime is busy.');
    job.phase='Zipping outputs…';
    runMessage(job.phase);
    syncProgressFallback(job);
    // Briefly show zero while the first request starts. A slow runtime
    // must not hold the countdown at zero for the duration of the request.
    setTimeout(()=>{
      if(!job.finished&&job.countdownSeconds===0){
        job.countdownSeconds=null;
        syncProgressFallback(job);
      }
    },200);
    const result=await outputWorker(job,'outputs');
    validateArchive(result,'/content/outputs');
    if(!Number.isSafeInteger(result.files)||result.files<1||result.size<1||!/^[a-f0-9]{64}$/.test(result.sha256))
      throw new Error('The output ZIP could not be verified.');
    job.result=result;
    checkRunCells(job);
    if(result.size>zipDownloadLimit)throw new Error('ZIP exceeds the '+formatBytes(zipDownloadLimit)+' download limit.');
    job.phase=null;
    runMessage('Downloading…');
    await downloadArchive(job);
    await disconnectAfterDownload(job);
  }catch(error){
    problem=job?.stopReason||error.message||'Automatic disconnect stopped.';
    if(job?.result&&!job.downloadConfirmed)problem+=' Check '+job.result.archive+'.';
  }finally{
    if(job){
      if(job.created&&!job.cleaned)await finishRuntimeWork(job).catch(()=>{});
      jobs.delete(job.path);
      job.finished=true;
      restoreRunCheckbox(job);
      addMenuItems();
    }
    outputRun=null;
    runControl.input.disabled=false;
    runControl.input.checked=false;
    if(problem&&job?.releaseRequested)runProblem('ZIP downloaded. Check the runtime connection. '+problem);
    else if(problem)runProblem(problem+' No automatic disconnect.');
    else runMessage(runAllLabel);
  }
}

window.addEventListener('pagehide',()=>stopOutputRun('The notebook was closed.'));
syncRunAllControl();
