// Preferences persist without tracking settings or sidebar activity.
const preferencesKey='colab-extras-preferences-v1';
const preferenceDefaults={overwrite:false};
let preferences={...preferenceDefaults};
try{
  const saved=JSON.parse(localStorage.getItem(preferencesKey)||'{}');
  for(const key of Object.keys(preferenceDefaults))if(typeof saved?.[key]==='boolean')preferences[key]=saved[key];
}catch{}
function preferencesRequest(args){
  if(args.action==='set'){
    if(jobs.size)throw new Error('Wait for the active operation to finish.');
    if(!Object.hasOwn(preferenceDefaults,args.key)||typeof args.value!=='boolean')throw new Error('Unknown setting.');
    const next={...preferences,[args.key]:args.value};
    localStorage.setItem(preferencesKey,JSON.stringify(next));preferences=next;
  }else if(args.action!=='get')throw new Error('Unknown settings request.');
  return {...preferences};
}
window.addEventListener('message',event=>{
  if(event.source!==window||event.origin!==location.origin||event.data?.channel!=='colab-extras-preferences')return;
  const {id,args}=event.data;if(typeof id!=='string')return;
  try{window.postMessage({channel:'colab-extras-preferences-result',id,result:preferencesRequest(args)},location.origin);}
  catch(error){window.postMessage({channel:'colab-extras-preferences-result',id,error:error.message},location.origin);}
});
class DownloadConfirmationTimeout extends Error {}
async function bridgeDownload(args,timeoutMs=30000){
  try{return await sendDownloadRequest(args,timeoutMs);}
  catch(error){
    if(!(error instanceof DownloadConfirmationTimeout))throw error;
    // Chrome may have saved the ZIP even though its acknowledgement was
    // delayed. Only retry a read. Never dispatch a second download.
    if(args.action==='download')return sendDownloadRequest({...args,action:'recoverDownload'},45000);
    if(args.action==='downloadState')return sendDownloadRequest(args,45000);
    throw error;
  }
}
function sendDownloadRequest(args,timeoutMs){
  return new Promise((resolve,reject)=>{
    const id=crypto.randomUUID();
    // For shutdown decisions only accept a reply on this request's own port.
    if(args.expectedBytes!==undefined){
      const {port1,port2}=new MessageChannel();
      const timer=setTimeout(()=>{port1.close();reject(new DownloadConfirmationTimeout('Download confirmation timed out.'));},timeoutMs);
      port1.onmessage=({data})=>{
        clearTimeout(timer);port1.close();
        data.error?reject(new Error(data.error)):resolve(data.result);
      };
      window.postMessage({channel:'colab-extras-main',id,args},location.origin,[port2]);
      return;
    }
    const listener=event=>{
      if(event.source!==window||event.origin!==location.origin||event.data?.channel!=='colab-extras-isolated'||event.data.id!==id)return;
      window.removeEventListener('message',listener);clearTimeout(timer);
      event.data.error?reject(new Error(event.data.error)):resolve(event.data.result);
    };
    const timer=setTimeout(()=>{window.removeEventListener('message',listener);reject(new Error('Download helper unavailable.'));},timeoutMs);
    window.addEventListener('message',listener);
    window.postMessage({channel:'colab-extras-main',id,args},location.origin);
  });
}
async function downloadPermission(){
  // Probe while the ZIP is being prepared. Optional tracking must never
  // make the ordinary download depend on a permission or popup setting.
  try{return (await bridgeDownload({action:'permission'},1000)).granted===true;}
  catch{return false;}
}
async function downloadArchive(job){
  // After ZIP creation the worker is already done. Colab's download or
  // Chrome's download manager may still be waiting for acknowledgement.
  let timer;
  const unconfirmed=new Promise((_,reject)=>{
    job.watchDownloadCancel=()=>{
      timer=setTimeout(()=>{
        job.downloadUnconfirmed=true;
        reject(new Error('Download cancellation was not confirmed.'));
      },cancellationGraceMs);
    };
  });
  try{await Promise.race([transferArchive(job),unconfirmed]);}
  finally{clearTimeout(timer);job.watchDownloadCancel=null;}
}
async function transferArchive(job){
  const tracked=await (job.downloadPermission||downloadPermission());
  assertRuntime(job.ctx);
  if(job.cancelled)throw new Error('Cancelled.');
  setStatus(job,'Downloading…',job.result.archive);
  if(tracked){
    // Once a download request is dispatched, do not retry through another
    // route: an uncertain response could otherwise create duplicate files.
    await managedDownload(job);
    return;
  }
  if(job.requireConfirmation)throw new Error('Chrome download tracking is required.');
  const files=document.querySelector('colab-file-browser')?.currentTree?.files;
  if(!files?.getFile)throw new Error('ZIP saved, but Colab file download is unavailable. Refresh Colab and try again.');
  const file=await files.getFile(job.result.archive);
  assertRuntime(job.ctx);
  if(job.cancelled)throw new Error('Cancelled.');
  await file.download({
    get canceled(){return job.cancelled;},
    update:n=>{
      if(job.cancelled||job.finished||job.finalizing)return;
      const fraction=Number.isFinite(n)?Math.min(1,Math.max(0,n)):null;
      setStatus(job,fraction!==null?`Downloading ${Math.round(fraction*100)}%`:'Downloading…',job.result.archive,false,fraction);
    }
  });
}
async function readZipDownload(job){
  const controller=job.transfer=new AbortController();
  let timer,stalled=false;
  function resetTimer(){
    clearTimeout(timer);
    timer=setTimeout(()=>{stalled=true;controller.abort();},30000);
  }
  async function receive(){
    if(job.requireConfirmation&&job.ctx.runtime.kind==='local'){
      const path='/api/contents/'+encodePath(job.result.archive)+'?content=1&format=base64';
      const response=await request(job.ctx,path,'GET',undefined,controller.signal,null);
      const {format,content}=await response.json();
      controller.signal.throwIfAborted();
      if(format!=='base64'||typeof content!=='string'||content.length>job.result.size*1.5+8)
        throw new Error('Unexpected local ZIP data.');
      const bytes=atob(content);
      if(bytes.length!==job.result.size)throw new Error('Incomplete ZIP transfer.');
      const chunks=[];
      for(let start=0;start<bytes.length;start+=65536){
        const block=new Uint8Array(Math.min(bytes.length-start,65536));
        for(let i=0;i<block.length;i++)block[i]=bytes.charCodeAt(start+i);
        chunks.push(block);
      }
      return new Blob(chunks,{type:'application/zip'});
    }
    const response=await request(job.ctx,'/files/'+encodePath(job.result.archive),'GET',undefined,controller.signal,null);
    controller.signal.throwIfAborted();
    if(!response.body?.getReader)throw new Error('Colab did not return a ZIP stream.');
    const reader=response.body.getReader();
    const chunks=[];
    let received=0,percent=-1;
    while(true){
      const {done,value}=await reader.read();
      controller.signal.throwIfAborted();
      if(done)break;
      if(!value.byteLength)continue;
      if(job.cancelled)throw new Error('Cancelled.');
      received+=value.byteLength;
      if(received>zipDownloadLimit || received>job.result.size)throw new Error('The ZIP size changed during download.');
      chunks.push(value);
      resetTimer();
      const progress=received/job.result.size;
      if(Math.floor(progress*100)!==percent){
        percent=Math.floor(progress*100);
        setStatus(job,'Downloading…',job.result.archive,false,progress);
      }
    }
    if(received!==job.result.size)throw new Error('Incomplete ZIP transfer. Try downloading the saved archive again.');
    return new Blob(chunks,{type:'application/zip'});
  }
  try{
    // Some proxies do not propagate aborts to a pending read().
    const aborted=new Promise((_,reject)=>{
      controller.signal.addEventListener('abort',()=>reject(controller.signal.reason),{once:true});
    });
    resetTimer();
    return await Promise.race([receive(),aborted]);
  }catch(error){
    controller.abort();
    if(stalled)throw new Error('No ZIP data arrived for 30 seconds. Check your connection and try again.');
    throw error;
  }finally{
    clearTimeout(timer);
    job.transfer=null;
  }
}
async function managedDownload(job){
  const blob=await readZipDownload(job);
  if(job.requireConfirmation){
    const hash=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
    const hex=Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('');
    if(hex!==job.result.sha256)throw new Error('The downloaded ZIP does not match the runtime copy.');
  }
  if(job.cancelled)throw new Error('Cancelled.');
  assertRuntime(job.ctx);
  const url=URL.createObjectURL(blob);
  try{
    const verification=job.requireConfirmation?{expectedBytes:blob.size}:{};
    const result=await bridgeDownload({action:'download',url,name:job.result.archive.split('/').pop(),operation:job.id,...verification});
    job.downloadId=result.id;
    const key={id:result.id,operation:job.id,...verification};
    let cancelSent=false;
    while(true){
      if(job.downloadUnconfirmed&&cancelSent)break;
      const cancel=job.cancelled&&!cancelSent;
      const status=await bridgeDownload({action:cancel?'cancelJobDownload':'downloadState',...key});
      if(cancel)cancelSent=true;
      if(status.state==='complete'){
        if(job.requireConfirmation&&status.verified!==true)throw new Error('The saved ZIP is unconfirmed.');
        job.downloadConfirmed=status.verified===true;
        break;
      }
      if(status.state==='interrupted')throw new Error(status.error||'Chrome interrupted the download.');
      if(status.state!=='in_progress')throw new Error('Chrome could not confirm the download status.');
      await sleep(500);
    }
  }finally{
    // Allow a late browser handoff to finish if the helper lost its response.
    setTimeout(()=>URL.revokeObjectURL(url),60000);
  }
}
