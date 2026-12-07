const status=document.querySelector('#status'),list=document.querySelector('#downloads');
async function message(args){
  const response=await chrome.runtime.sendMessage(args);
  if(response.error)throw new Error(response.error);
  return response.result;
}
let managedIds;
let watchingDownloads=false;
function refreshDownloads(){
  refresh().catch(error=>{status.textContent=error.message;});
}
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area==='local'&&changes.downloads){
    managedIds=new Set((changes.downloads.newValue||[]).map(record=>record.id));
    refreshDownloads();
  }
});
async function refresh(){
  const {granted}=await message({action:'permission'});
  document.querySelector('#enable-downloads').hidden=granted;
  if(!granted){
    list.replaceChildren();
    status.textContent='ZIP and download is ready. Optional tracking is off.';
    return;
  }
  if(!watchingDownloads){
    chrome.downloads.onChanged.addListener(change=>{
      if((change.state||change.exists)&&(!managedIds||managedIds.has(change.id)))refreshDownloads();
    });
    chrome.downloads.onErased.addListener(id=>{
      if(!managedIds||managedIds.has(id))refreshDownloads();
    });
    watchingDownloads=true;
  }
  const result=await message({action:'list'});
  managedIds=new Set(result.downloads.map(item=>item.id));
  list.replaceChildren();
  status.textContent=result.downloads.length?'Downloads created by Colab Extras.':'Tracking is active. Click ZIP and download in Colab to download a folder.';
  for(const item of result.downloads){
    const row=document.createElement('p'),label=document.createElement('span');
    label.textContent=item.name+' · '+item.state;row.append(label);
    const action=item.state==='in_progress'?'cancel':item.state==='complete'&&item.exists?'remove':null;
    if(action){
      const button=document.createElement('button');
      button.textContent=action==='cancel'?'Cancel download':'Delete local copy';
      button.addEventListener('click',async event=>{
        if(!event.isTrusted)return;
        if(action==='remove'&&!confirm('Permanently delete this downloaded file?\n\n'+item.filename+'\n\nCopies elsewhere are unaffected.'))return;
        try{await message({action,id:item.id});await refresh();}catch(error){status.textContent=error.message;}
      });
      row.append(button);
    }
    list.append(row);
  }
}
document.querySelector('#enable-downloads').addEventListener('click',async()=>{
  try{
    await chrome.permissions.request({permissions:['downloads']});
    await refresh();
  }catch(error){status.textContent=error.message;}
});
refreshDownloads();

const preferencesStatus=document.querySelector('#preferences-status');
async function preferences(args){
  const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
  if(!tab)throw new Error('Open a Colab notebook to change these settings.');
  const response=await chrome.tabs.sendMessage(tab.id,{channel:'preferences',...args});
  if(response.error)throw new Error(response.error);
  for(const input of document.querySelectorAll('[data-preference]')){
    input.checked=Boolean(response.result[input.dataset.preference]);input.disabled=false;
  }
}
for(const input of document.querySelectorAll('[data-preference]'))input.addEventListener('change',async()=>{
  input.disabled=true;
  try{await preferences({action:'set',key:input.dataset.preference,value:input.checked});preferencesStatus.textContent='Setting saved.';}
  catch(error){input.checked=!input.checked;input.disabled=false;preferencesStatus.textContent=error.message;}
});
preferences({action:'get'}).catch(()=>{preferencesStatus.textContent='Open or refresh a Colab notebook to change these settings.';});
