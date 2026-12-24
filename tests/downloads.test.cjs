const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
function harness({granted=true,owner='extension-id'}={}){
  let callback,records=[],next=1;
  const calls=[];
  const items=new Map();
  const chrome={
    runtime:{id:'extension-id',getURL:p=>'chrome-extension://extension-id/'+p,onMessage:{addListener:f=>callback=f}},
    permissions:{contains:async()=>granted},
    storage:{local:{get:async()=>({downloads:records}),set:async v=>records=v.downloads}},
    downloads:{
      download:async args=>{calls.push(['download',args]);const id=next++;items.set(id,{id,byExtensionId:owner,state:'complete',exists:true,filename:args.filename});return id;},
      search:async({id})=>items.has(id)?[items.get(id)]:[],
      cancel:async id=>calls.push(['cancel',id]),removeFile:async id=>calls.push(['remove',id])
    }
  };
  const sandbox={chrome,URL};vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../extension/downloads.js'),'utf8'),sandbox);
  const send=(args,popup=false,tabId=1)=>new Promise(resolve=>callback(args,popup?
    {url:chrome.runtime.getURL('popup.html')}:{id:chrome.runtime.id,frameId:0,url:'https://colab.research.google.com/drive/test',tab:{id:tabId,windowId:3}},resolve));
  return {send,calls,items};
}
const download={action:'download',url:'blob:https://colab.research.google.com/abc',name:'test.zip',operation:'11111111-1111-4111-8111-111111111111'};
test('managed downloads retain an exact operation association',async()=>{
  const {send,calls}=harness();
  const response=await send(download);
  assert.equal(response.result.id,1);
  const list=await send({action:'list'},true);
  assert.equal(list.result.downloads[0].operation,download.operation);
  assert.equal(calls.find(c=>c[0]==='download')[1].saveAs,false);
});
test('a webpage cannot remove a local download',async()=>{
  const {send,calls}=harness();await send(download);
  const result=await send({action:'remove',id:1});
  assert.match(result.error,/popup/);
  assert.equal(calls.filter(c=>c[0]==='remove').length,0);
});
test('untracked or other-extension downloads cannot be removed',async()=>{
  const {send,calls}=harness({owner:'another-extension'});await send(download);
  assert.match((await send({action:'remove',id:1},true)).error,/not managed/);
  assert.match((await send({action:'remove',id:99},true)).error,/not managed/);
  assert.equal(calls.filter(c=>c[0]==='remove').length,0);
});
test('permission is optional and missing permission does not start a download',async()=>{
  const {send,calls}=harness({granted:false});
  assert.equal((await send({action:'permission'})).result.granted,false);
  assert.ok((await send(download)).error);
  assert.equal(calls.length,0);
});
test('only Colab blob ZIP downloads are accepted',async()=>{
  const {send,calls}=harness();
  assert.ok((await send({...download,url:'https://example.com/file'})).error);
  assert.ok((await send({...download,name:'../file.zip'})).error);
  assert.equal(calls.length,0);
});

test('only the originating tab and job can observe or cancel its tracked download',async()=>{
  const {send,calls,items}=harness();
  const {id}=(await send(download)).result;
  const key={id,operation:download.operation};
  items.get(id).state='in_progress';
  assert.equal((await send({...key,action:'downloadState'})).result.state,'in_progress');
  assert.ok((await send({...key,action:'downloadState'},false,9)).error);
  assert.ok((await send({...key,action:'cancelJobDownload',operation:'different'})).error);
  assert.equal(calls.filter(c=>c[0]==='cancel').length,0);
  await send({...key,action:'cancelJobDownload'});
  assert.equal(calls.filter(c=>c[0]==='cancel').length,1);
  items.get(id).state='complete';
  assert.equal((await send({...key,action:'downloadState'})).result.state,'complete');
});

test('download recovery requires one exact tab, operation, name, extension and blob URL',async()=>{
  const {send,items,calls}=harness();
  const recovery={...download,action:'recoverDownload',expectedBytes:555};
  assert.ok((await send(recovery)).error);
  const {id}=(await send(download)).result;
  const item=items.get(id);
  item.url=download.url;
  assert.equal((await send(recovery)).result.id,id);
  assert.equal((await send(recovery)).result.verified,undefined);
  assert.ok((await send(recovery,false,2)).error);
  for(const key of ['url','name','operation'])assert.ok((await send({...recovery,[key]:'other'})).error);
  item.byExtensionId='other';
  assert.ok((await send(recovery)).error);
  item.byExtensionId='extension-id';
  assert.equal(calls.length,1);
  await send(download);
  assert.ok((await send(recovery)).error);
});
test('automatic verification requires a complete matching file in this tab and operation',async()=>{
  const {send,items}=harness();
  const {id}=(await send(download)).result;
  const query={action:'downloadState',id,operation:download.operation,expectedBytes:4242};
  const item=items.get(id);
  Object.assign(item,{fileSize:4242,bytesReceived:4242});
  assert.equal((await send(query)).result.verified,true);
  for(const [key,value] of Object.entries({exists:false,fileSize:-1,bytesReceived:4241,error:'FILE_FAILED'})){
    const before=item[key];item[key]=value;
    assert.ok((await send(query)).error);
    item[key]=before;
  }
  for(const state of ['in_progress','interrupted']){
    item.state=state;
    assert.equal((await send(query)).result.verified,undefined);
  }
  assert.ok((await send(query,false,2)).error);
  assert.ok((await send({...query,operation:'wrong'})).error);
});
