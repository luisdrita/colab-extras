window.addEventListener('message',async event=>{
  if(event.source!==window||event.origin!==location.origin||event.data?.channel!=='colab-extras-main')return;
  const {id,args}=event.data;
  if(typeof id!=='string'||!['permission','download','recoverDownload','downloadState','cancelJobDownload'].includes(args?.action))return;
  const port=event.ports?.[0];
  const respond=data=>{
    if(port){port.postMessage(data);port.close();}
    else window.postMessage({channel:'colab-extras-isolated',id,...data},location.origin);
  };
  try{
    const result=await chrome.runtime.sendMessage(args);
    respond(result);
  }catch(error){
    respond({error:error.message});
  }
});

// Settings are requested only by this extension's popup and applied in the
// active Colab tab, where its operation preferences are stored.
chrome.runtime.onMessage.addListener((args,sender,reply)=>{
  if(sender.id!==chrome.runtime.id||sender.url!==chrome.runtime.getURL('popup.html')||args.channel!=='preferences')return;
  const id=crypto.randomUUID();
  const listener=event=>{
    if(event.source!==window||event.origin!==location.origin||event.data?.channel!=='colab-extras-preferences-result'||event.data.id!==id)return;
    clearTimeout(timer);window.removeEventListener('message',listener);
    reply({result:event.data.result,error:event.data.error});
  };
  const timer=setTimeout(()=>{window.removeEventListener('message',listener);reply({error:'Refresh the Colab tab to load its settings.'});},5000);
  window.addEventListener('message',listener);
  window.postMessage({channel:'colab-extras-preferences',id,args},location.origin);
  return true;
});
