import { spawn,execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { createServer } from 'node:net'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { once } from 'node:events'
import { performance } from 'node:perf_hooks'
const base=path.resolve(import.meta.dirname,'..')
const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'manji-lab-'))
console.log(scratch)
function seed(n) {
 const root=path.join(scratch,'seed'+n)
 if(fs.existsSync(root))return root
 const data=path.join(root,'data'),photos=path.join(root,'uploads')
 fs.mkdirSync(data,{recursive:true});fs.mkdirSync(photos)
 execFileSync(process.execPath,['server/scripts/seed.js'],{cwd:base,env:{...process.env,DATA_DIR:data,UPLOADS_DIR:photos,PHOTO_STORAGE:'local'},stdio:'pipe'})
 const db=new DatabaseSync(path.join(data,'travel.db'))
 db.exec("BEGIN; UPDATE users SET username='我的足迹';")
 const q=db.prepare("INSERT INTO footprints(user_id,title,lat,lng,category,visit_date,created_at,updated_at) VALUES(1,?,?,?,'城市','2020-01-01','2020-01-01','2020-01-01')")
 let r=1;const rand=()=> (r=r*16807%2147483647)/2147483647
 for(let i=db.prepare('select count(*) n from footprints').get().n;i<n;i++)q.run('旅行 '+i,23+rand()*18,99+rand()*22)
 db.exec('COMMIT');db.close()
 fs.writeFileSync(path.join(root,'preferences.json'),'{"keyNoticeShown":true}')
 fs.writeFileSync(path.join(root,'preview.json'),'{"notice":true}')
 return root
}
async function start(kind,n,index){
 const stable=kind==='stable'
 const root=stable||index==='rollback'?path.join(scratch,'v2',stable?'library':'Manji'):path.join(scratch,kind+n+'-'+index)
 if(!stable&&index!=='rollback')fs.cpSync(seed(n),root,{recursive:true})
 if(index==='compat'){
   const source=path.join(scratch,'electron11-old')
   for(const file of ['data','uploads','tile-cache.sqlite'])fs.cpSync(path.join(source,file),path.join(root,file),{recursive:true})
 }
 const native=kind!=='electron'
 const exe=stable?(process.env.MANJI_STABLE_EXE||path.join(base,'native/target/release/Manji.exe')):kind==='baseline'?path.join(base,'native/target/manji-baseline.exe'):native?path.join(base,'native/target/release/manji-preview.exe'):path.resolve(process.env.MANJI_ELECTRON_EXE||path.join(base,'../Map/desktop/release/win-unpacked/漫迹.exe'))
 const srv=createServer().listen(0,'127.0.0.1');await once(srv,'listening')
 const port=srv.address().port;srv.close()
 const env={...process.env,MANJI_TEST_NO_TRAY:index==='compat'?'0':'1',MANJI_DISABLE_UPDATE:'1',MANJI_DATA_DIR:root,MANJI_DEBUG_PORT:String(port),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port='+port,WEBVIEW2_USER_DATA_FOLDER:path.join(root,'wv')}
 if(stable){
   env.MANJI_DATA_DIR=path.dirname(root)
   env.WEBVIEW2_USER_DATA_FOLDER=path.join(scratch,'v2','wv')
   env.MANJI_DISABLE_UPDATE='0'
 }
 delete env.ELECTRON_RUN_AS_NODE
 const begin=performance.now()
 const proc=spawn(exe,[],{env,cwd:stable?path.dirname(root):root,stdio:['ignore','ignore','pipe']})
 proc.stderr.on('data',s=>{if(/panic|Error:|failed to run/i.test(s))console.error(String(s).slice(0,300))})
 const until=async fn=>{
  for(let i=0;i<600;i++){
   if(proc.exitCode!==null)throw Error('退出 '+proc.exitCode)
   try{let ok=await fn();if(ok)return ok}catch{}
   await sleep(15)
  }
  throw Error('超时 '+kind+' pid '+proc.pid+' port '+port)
 }
 const target=await until(async()=> (await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page'&&/^https?:/.test(t.url)))
 const ws=new WebSocket(target.webSocketDebuggerUrl);await once(ws,'open')
 const callbacks=new Map(),errors=[]
 let seq=0
 ws.onmessage=e=>{
  const {id,method,params,error,result}=JSON.parse(e.data)
  if(id){callbacks.get(id)?.(error,result);callbacks.delete(id)}
  if(method==='Runtime.exceptionThrown')errors.push(params.exceptionDetails.exception?.description||params.exceptionDetails.text)
  if(method==='Log.entryAdded'&&['javascript','security'].includes(params.entry.source))errors.push(params.entry.text.slice(0,220))
 }
 const send=(method,params={})=>new Promise((resolve,reject)=>{
  callbacks.set(++seq,(err,r)=>err?reject(Error(err.message)):resolve(r))
  ws.send(JSON.stringify({id:seq,method,params}))
 })
 const run=async expression=>{
  const {result,exceptionDetails}=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true})
  if(exceptionDetails)throw Error(exceptionDetails.exception?.description||JSON.stringify(exceptionDetails))
  return result.value
 }
 await send('Runtime.enable');await send('Log.enable')
 if(process.argv[2]==='profile'){
   await send('Profiler.enable')
   await send('Profiler.start')
 }
 async function close(){
  await send('Runtime.evaluate',{expression:"window.manjiDesktop?.answerClose({action:'quit',remember:false});true"}).catch(()=>{})
  ws.close()
  if(proc.exitCode===null)await Promise.race([once(proc,'exit'),sleep(3000)])
  if(proc.exitCode===null)throw Error('无法正常退出 '+proc.pid)
 }
 try{
 await until(()=>run("document.querySelector('.nav-badge')?.textContent==='"+n+"' && !!document.querySelector('.leaflet-container') && !document.querySelector('.album-entry').disabled"))
 const ready=Math.round(performance.now()-begin)
 if(process.argv[2]==='compare'){
   const counters=await run('('+observeMap.toString()+')('+n+')')
   const offset=performance.now()-begin-counters.end
   const absolute=t=>t==null?null:Math.round(offset+t)
   return {run,send,root,ready,begin,pid:proc.pid,errors,close,until,
    samples:{fcp:absolute(counters.fcp),markers:absolute(counters.markers),tiles:absolute(counters.tiles),
      both:absolute(counters.both),paint:absolute(counters.paint),count:counters.count,clusters:counters.clusters,viewport:counters.viewport}}
 }
 if(process.argv[2]==='timing')await run(`(()=>{
  const log=window.events=[]
  const test=()=>[Math.floor(performance.now()), document.visibilityState,document.hasFocus(),document.readyState,document.querySelectorAll('.cluster-badge').length,[...document.querySelectorAll('.leaflet-tile')].filter(i=>i.naturalWidth).length,document.querySelectorAll('.leaflet-tile-loaded').length,document.querySelector('.map-root')?.dataset.markerCount];
  let prev=''
  const sample=(event='')=>{const values=test();const key=JSON.stringify(values.slice(1));if(prev!==key||event){if(log.length<45)log.push([event,...values]);prev=key}}
  sample('begin');const t=setInterval(sample,10);setTimeout(()=>clearInterval(t),1000);
  document.addEventListener('visibilitychange',()=>sample('visibility'))
  let n=0;function tick(){sample('frame');if(++n<4)requestAnimationFrame(tick)}requestAnimationFrame(tick)
  return true
 })()`)
 await run("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))")
 const paint=Math.round(performance.now()-begin)
 return {run,send,root,ready,paint,begin,exe,env,pid:proc.pid,errors,close,until}
 }catch(e){console.log(errors.slice(0,3),await run("[location.href,document.body.innerText.slice(0,150),typeof manjiDesktop,document.querySelector('.nav-badge')?.textContent]"));await close();throw e}
}
async function inspect(app){
 const {run,send,root}=app
 await sleep(1800)
 console.log(app.ready,app.paint,await run("[innerWidth,innerHeight,document.body.innerText.slice(0,90),document.querySelectorAll('.leaflet-tile-loaded').length,performance.getEntriesByType('resource').filter(e=>e.name.includes('wasm')).map(e=>e.transferSize)]"),app.errors.slice(0,3))
 fs.writeFileSync(path.join(root,'view.jpg'),Buffer.from((await send('Page.captureScreenshot',{format:'jpeg',quality:80})).data,'base64'))
 if(await run('!!window.manjiDesktop.request'))console.log(await run(`(async()=>{const m=window.manjiDesktop,req=m.request;
 const blob=await (await fetch('/album-samples/sh-01-bund.jpg')).blob(),file=new File([blob],'test.jpg',{type:'image/jpeg'})
 const meta=await m.exif(file),thumb=await m.resize(file,true)
 const raw=await window.__TAURI_INTERNALS__.invoke('photo',new Uint8Array(await file.arrayBuffer()),{headers:{'x-task':'exif'}}).catch(e=>e); return [raw?.constructor.name,raw?.byteLength,raw?.error,raw instanceof ArrayBuffer?new TextDecoder().decode(raw).slice(0,150):JSON.stringify(raw).slice(0,100),file.type,meta,thumb.size,await req('/api/local/tile-cache','GET'),await m.updates.getState()]})()`))
}
if(process.argv[2]==='inspect'){
 const app=await start(process.argv[3]||'tauri',11,0);try{await inspect(app)}finally{await app.close()}
}

async function album(app,n){
 const {run,until}=app
 await run("if(!document.querySelector('.album-card'))document.querySelector('.album-entry').click();else document.querySelector('.album-repick')?.click();true")
 await until(()=>run("!!document.querySelector('.album-file')"))
 const names=fs.readdirSync(path.join(base,'client/public/album-samples')).filter(x=>x.endsWith('.jpg'))
 return run(`(async()=>{
 const samples=await Promise.all(${JSON.stringify(names)}.map(async name=>(await fetch('/album-samples/'+name)).blob()))
 const dt=new DataTransfer()
 for(let i=0;i<${n};i++)dt.items.add(new File([samples[i%samples.length]],i+'.jpg',{type:'image/jpeg'}))
 const input=document.querySelector('.album-file');input.files=dt.files
 const t=performance.now()
 input.dispatchEvent(new Event('change',{bubbles:true}))
 while(!document.querySelector('.album-stats')&&performance.now()-t<30000) await new Promise(r=>setTimeout(r,6))
 return {ms:Math.round(performance.now()-t),stats:[...document.querySelectorAll('.album-stat b')].map(el=>+el.textContent)}
 })()`)
}
async function drag({run,send}){
 const initial=await run(`window.times=[];window.tick=t=>{times.push(t);if(!window.done)requestAnimationFrame(tick)};window.done=false;requestAnimationFrame(tick);document.querySelector('.leaflet-map-pane').style.transform`)
 const move=(type,x,y)=>send('Input.dispatchMouseEvent',{type,x,y,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:type==='mouseMoved'?0:1})
 await move('mousePressed',520,380)
 for(let i=1;i<=90;i++){await move('mouseMoved',520+i*3,380+Math.round(70*Math.sin(i/18)));await sleep(12)}
 await move('mouseReleased',790,313)
 return run(`(()=>{window.done=true;const dt=times.slice(1).map((v,i)=>v-times[i]).sort((a,b)=>a-b);return {fps:Math.round(dt.length*1000/(times.at(-1)-times[0])),p95:Math.round(dt[Math.floor(dt.length*.95)]*10)/10,slow:dt.filter(x=>x>50).length,moved:document.querySelector('.leaflet-map-pane').style.transform!==${JSON.stringify(initial)}}})()`)
}
async function measure(kind,n,index){
 const app=await start(kind,n,index)
 try{
 const {ready,paint,run,begin,pid,errors}=app
 const t=await run(`(async()=>{const t=performance.now();while(performance.now()-t<5000){const imgs=[...document.querySelectorAll('.leaflet-tile')];if(imgs.length>=10&&imgs.every(i=>i.naturalWidth&&i.complete))return imgs.length;await new Promise(r=>setTimeout(r,15))}return 0})()`)
 const tiles=t?Math.round(performance.now()-begin):null
 let complete=null
 if(kind==='tauri'){
  await app.until(()=>run("document.querySelector('.map-root').dataset.markerCount==='"+n+"'"))
  complete=Math.round(performance.now()-begin)
 }
 await sleep(Math.max(100,2200-(performance.now()-begin)))
 const memory=JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-File',path.join(import.meta.dirname,'memory.ps1'),String(pid)],{encoding:'utf8'}))
 const viewport=await run('[innerWidth,innerHeight]')
 const interaction=await drag(app)
 const photos={}
 if(n===11){await sleep(250);for(const count of [100,500])photos[count]=await album(app,count)}
 const result={kind,n,index,ready,paint,t,tiles,complete,viewport,...memory,...interaction,photos,errors:errors.slice(0,3)}
 console.log(JSON.stringify(result))
 fs.appendFileSync(path.join(scratch,'measure.jsonl'),JSON.stringify(result)+'\n')
 }finally{await app.close()}
}
if(process.argv[2]==='bench'){
 for(let i=0;i<Number(process.argv[3]||3);i++)for(const n of (process.argv[4]||'11,1000,10000').split(',').map(Number)){
  for(const kind of i%2?['tauri','electron']:['electron','tauri'])await measure(kind,n,i)
 }
}

async function smoke(app){
 const {run,until,errors,root}=app
 const click=async selector=>{await until(()=>run('!!document.querySelector('+JSON.stringify(selector)+')'));await run('document.querySelector('+JSON.stringify(selector)+').click();true')}
 const wait=condition=>until(()=>run(condition))
 await wait("document.querySelector('.map-root').dataset.markerCount==='11'")
 await click('.settings-btn');await click('.settings-card [title=关闭]')
 await click('.route-main');await wait("!!document.querySelector('.route-main.active')");await sleep(250);await click('.route-main')
 await click('.fog-btn');await wait("!!document.querySelector('.fog-legend')");await sleep(350);await click('.fog-btn')
 await click('.map-tools > .tool-btn');await wait("[...document.querySelectorAll('.leaflet-tile')].some(i=>i.src.includes('satellite')&&i.naturalWidth)");await click('.map-tools > .tool-btn')
 console.log('settings, route, fog, satellite OK')
 await click('[title=旅行统计]');await click('.medal-entry');await wait("!!document.querySelector('.badge-showcase')");await sleep(400);await click('[title=返回统计]')
 await click('.atlas-entry');await click('.tz-btn.primary');await wait("document.querySelector('.tz-report-img-wrap img')?.naturalWidth>600")
 console.log('badge, atlas, poster width',await run("document.querySelector('.tz-report-img-wrap img').naturalWidth"))
 await click('.tz-report-close');await click('.stats-card [title=关闭]')
 await run("window.pane=document.querySelector('.leaflet-map-pane');true")
 await click('.local-books');await click('.book-create')
 await wait("!!document.querySelector('.book-edit input')")
 await run("const i=document.querySelector('.book-edit input');i.value='独立测试';i.dispatchEvent(new Event('input',{bubbles:true}));true")
 await click('.book-edit [type=submit]')
 await wait("document.querySelector('.map-root').dataset.markerCount==='0'")
 await run("if(!document.querySelector('.book-switch select'))document.querySelector('.local-books').click();true")
 await wait("!!document.querySelector('.book-switch select')")
 await run("const sel=document.querySelector('.book-switch select');sel.value='1';sel.dispatchEvent(new Event('change',{bubbles:true}));true")
 await wait("document.querySelector('.map-root').dataset.markerCount==='11'&&window.pane===document.querySelector('.leaflet-map-pane')")
 console.log('book switch without reload OK')
 const result=await run('('+functional.toString()+')()')
 console.log(result,errors.slice(0,5))
 if(!result.ok||errors.length)throw Error('smoke failed')
 await sleep(400)
 const db=new DatabaseSync(path.join(root,'data/travel.db'),{readOnly:true})
 const count=db.prepare('select count(*) n from photos').get().n
 const orphan=db.prepare('pragma foreign_key_check').all()
 const files=fs.readdirSync(path.join(root,'uploads')).length
 db.close()
 if(orphan.length||files!==fs.readdirSync(path.join(seed(11),'uploads')).length)throw Error('file cleanup')
 console.log('sqlite integrity and photo cleanup OK',count,files)
}
async function functional(){
 const m=window.manjiDesktop,req=(p,method='GET',book=1,body={})=>m.request('/api/'+p,method,book,body)
 const ok=(v,reason)=>{if(!v)throw Error(reason)}
 const conflict=async fn=>{try{await fn()}catch(e){if(e.status===409)return}throw Error('expected 409')}
 const visible=async url=>{const i=new Image();i.src=url;return i.decode().then(()=>true,()=>false)}
 const first=await req('footprints')
 const url=first.footprints.find(f=>f.photos.length).photos[0].url
 ok(await visible(url),'photo')
 const book=await req('local/book','POST',1,{id:2})
 ok(book.bookState.current.name==='独立测试','book')
 ok(!await visible(url+'?x=2'),'book photo isolation')
 await conflict(()=>req('footprints'))
 await req('local/books/2','PATCH',2,{name:'旧城'})
 const file=new File([await(await fetch('/album-samples/sh-01-bund.jpg')).blob()],'photo.jpg',{type:'image/jpeg'})
 const upload=new FormData()
 for(const [k,v] of Object.entries({title:'上海',visitDate:'2025-01-01',category:'城市',lat:'31.2',lng:'121.5',inRoute:'1'}))upload.append(k,v)
 upload.append('photos',await m.resize(file,false));upload.append('thumbs',await m.resize(file,true))
 const {footprint:f,storage}=await req('footprints','POST',2,upload)
 const fp='footprints/'+f.id
 ok(storage.photoCount===1&&await visible(f.photos[0].thumbUrl),'upload')
 const changes=[{id:f.id,revision:1,inRoute:true,routeMode:'train'}]
 await conflict(()=>req('route','PUT',2,{changes:[...changes,...changes]}))
 await req('route','PUT',2,{changes})
 const r=await req(fp+'/route','PATCH',2,{inRoute:false,revision:2})
 ok(!r.footprint.inRoute&&r.footprint.routeMode==='train','route mode')
 const edit=new FormData()
 for(const [k,v] of upload)if(typeof v==='string')edit.append(k,v)
 edit.append('revision','3');edit.set('title','上海外滩')
 const saved=await req(fp,'PUT',2,edit)
 ok(saved.footprint.photos.length===1&&saved.footprint.title==='上海外滩','edit')
 await conflict(()=>req(fp,'PUT',2,edit))
 const atlas={marks:{310000:3},revision:0}
 await req('atlas','PUT',2,atlas);await conflict(()=>req('atlas','PUT',2,atlas))
 ok((await req('atlas','GET',2)).marks['310000']===3,'atlas')
 await conflict(()=>req('local/books/2','DELETE',2,{name:'旧城',photos:0,footprints:1}))
 const remove=await req('local/books/2','DELETE',2,{name:'旧城',photos:1,footprints:1,version:f.id+':'+saved.footprint.revision})
 ok(remove.footprints.length===11,'delete')
 await conflict(()=>req('local/books/1','DELETE',1,{name:'我的足迹',footprints:11,photos:first.bookState.photos}))
 const second=await req('footprints','POST',1,upload)
 await conflict(()=>req('footprints/'+second.footprint.id,'DELETE',1,{revision:0}))
 await req('footprints/'+second.footprint.id,'DELETE',1,{revision:second.footprint.revision})
 const batch=new FormData()
 const fields={title:'批量导入',visitDate:'2026-02-02',lat:32,lng:121,notes:'测试'.repeat(60)}
 batch.append('batch',JSON.stringify([{fields,count:2},{fields:{...fields,title:'第二站'},count:1}]))
 for(let i=0;i<3;++i)for(const key of ['photos','thumbs'])batch.append(key,upload.get(key))
 const added=(await req('footprints','POST',1,batch)).footprints
 ok(added.length===2&&added[0].photos.length===2&&added[1].photos.length===1,'batch')
 const brief=(await req('footprints')).footprints.find(f=>f.id===added[0].id)
 ok(brief.partial&&brief.photoCount===2&&brief.photos.length===1&&brief.notes.length===48,'summary')
 const full=(await req('footprints/'+brief.id)).footprint
 ok(full.notes===fields.notes&&full.photos.length===2,'full detail')
 for(const item of added)await req('footprints/'+item.id,'DELETE',1,{revision:item.revision})
 const cache=await req('local/tile-cache')
 ok(cache.count>0,'tile cache')
 const clear=await req('local/tile-cache','DELETE')
 ok(clear.count===0,'cache clear')
 return {ok:true,count:first.bookState.photos,cache:cache.count,storage:storage.usedBytes}
}
if(process.argv[2]==='smoke'){
 const app=await start('tauri',11,0)
 try{await smoke(app)}catch(e){console.error(app.errors.slice(0,3),await app.run('document.body.innerText.slice(-285)'));throw e}finally{await app.close()}
}

if(process.argv[2]==='stable'){
 const legacy=await start('electron',11,'seed')
 try{
   await legacy.until(()=>legacy.run("document.querySelectorAll('.leaflet-tile-loaded').length>=12"))
 }finally{await legacy.close()}
 const source=path.join(scratch,'v2','Manji')
 fs.mkdirSync(path.dirname(source))
 fs.renameSync(legacy.root,source)
 const app=await start('stable',11,0)
 try{
   const state=await app.run('manjiDesktop.updates.getState()')
   console.log('production',state)
   const expectedVersion=process.env.MANJI_EXPECT_VERSION ||
     JSON.parse(fs.readFileSync(path.join(base,'native/tauri.prod.conf.json'),'utf8')).version
   if(!state.enabled||state.currentVersion!==expectedVersion)throw Error('wrong build, expected '+expectedVersion)
   await app.until(()=>app.run("document.querySelector('.fp-pin-photo img')?.naturalWidth>0"))
   const db=new DatabaseSync(path.join(app.root,'data','travel.db'),{readOnly:true})
   const photos=db.prepare('SELECT filename,thumb_filename FROM photos').all()
   db.close()
   if(!photos.length)throw Error('missing photos')
   for(const name of photos.flatMap(p=>Object.values(p)).filter(Boolean)){
     const bytes=p=>fs.readFileSync(path.join(p,'uploads',name))
     if(!bytes(source).equals(bytes(app.root)))throw Error('photo mismatch')
   }
   console.log('migration OK',photos.length)
   if(process.env.MANJI_EXPECT_UPDATE){
     const update=await app.run('manjiDesktop.updates.check()')
     console.log('updater',update)
     if(update.status!==process.env.MANJI_EXPECT_UPDATE)throw Error('update status mismatch')
   }else await smoke(app)
 }finally{await app.close()}
 const rollback=await start('electron',11,'rollback')
 try{
   await rollback.until(()=>rollback.run("document.querySelector('.fp-pin-photo img')?.naturalWidth>0"))
   console.log('Electron rollback OK')
 }finally{await rollback.close()}
}
if(process.argv[2]==='compat'){
 const old=await start('electron',11,'old')
 try{
  await old.until(()=>old.run("document.querySelectorAll('.leaflet-tile-loaded').length>=25"))
  await sleep(450)
 }finally{await old.close()}
 const cacheFile=path.join(old.root,'tile-cache.sqlite')
 const db=new DatabaseSync(cacheFile)
 const hit=db.prepare("select id,data from tiles where type='image/png' limit 1").get()||db.prepare('select id,data from tiles limit 1').get()
 // 独立副本里的标识字节用来区分磁盘命中与联网重下。
 const bytes=Buffer.concat([Buffer.from(hit.data),Buffer.from('cache-test')])
 db.prepare('update tiles set data=?,expires=?,staleUntil=? where id=?').run(bytes,Date.now()+600000,Date.now()+600000,hit.id)
 db.close()
 const app=await start('tauri',11,'compat')
 const {run,until,exe,env,pid}=app
 try{
  const size=await run("fetch('http://manji.localhost/api/local/tiles/"+hit.id+"').then(r=>r.arrayBuffer()).then(b=>b.byteLength)")
  if(bytes.length!==size)throw Error('cache mismatch '+size)
  console.log('Electron database & cache OK',hit.id,size)
  await until(()=>run("document.querySelector('.fp-pin-photo img')?.naturalWidth>0"))
  const search=await run("window.manjiDesktop.request('/api/search?q=Shanghai','GET',1).then(x=>[x.provider,x.results.length]).catch(e=>e.message)")
  console.log('search',search)
  const ps=cmd=>execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',cmd],{encoding:'utf8'}).trim()
  const hwnd=ps('(Get-Process -Id '+pid+').MainWindowHandle')
  const visible=()=>ps(`Add-Type -Namespace ManjiLab -Name VerifyWindow -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll")]public static extern bool IsWindowVisible(System.IntPtr h);'; [ManjiLab.VerifyWindow]::IsWindowVisible([IntPtr]::new([long]${hwnd}))`)==='True'
  if(!visible())throw Error('window not visible')
  ps('(Get-Process -Id '+pid+').CloseMainWindow()')
  await until(()=>run("!!document.querySelector('.close-tray-btn')"))
  await run("document.querySelector('.close-tray-btn').click();true")
  await sleep(420)
  if(visible())throw Error('tray minimize failed')
  const other=spawn(exe,[],{env,stdio:'ignore'})
  await once(other,'exit')
  await sleep(450)
  if(!visible())throw Error('restore failed')
  console.log('tray and single instance OK',pid)
 }finally{await app.close()}
}
if(process.argv[2]==='preview'){
 const target=path.join(process.env.APPDATA,'cn.yingzhengyu.manji.preview')
 if(!fs.existsSync(target)){
  fs.cpSync(seed(11),target,{recursive:true,errorOnExist:true,force:false})
 }
 console.log('preview',target)
}

if(process.argv[2]==='profile'){
 const app=await start('tauri',10000,'trace')
 try{
   await app.until(()=>app.run("document.querySelector('.map-root').dataset.markerCount==='10000'"))
   const summary=await app.run(`(()=>{const count=[...document.querySelectorAll('.cluster-badge')].map(el=>+el.textContent)
     return {count:count.length,pins:document.querySelectorAll('.fp-marker').length,sum:count.reduce((a,b)=>a+b,0),top:count.sort((a,b)=>b-a).slice(0,5),duration:performance.now(),entries:performance.getEntriesByType('resource').filter(x=>x.name.includes('ipc.localhost')).map(x=>[x.name.split('/').at(-1),Math.round(x.duration)]).slice(0,8)}
   })()`)
   const {profile}=await app.send('Profiler.stop')
   const rank=profile.nodes.map(x=>[x.hitCount,x.callFrame.functionName,x.callFrame.url.split('/').pop(),x.callFrame.columnNumber]).sort((a,b)=>b[0]-a[0])
   console.log('ready',app.ready,'paint',app.paint,'settled',Math.round(performance.now()-app.begin),summary,rank.slice(0,14))
   fs.writeFileSync(path.join(scratch,'profile.json'),JSON.stringify(profile))
 }finally{await app.close()}
}

if(process.argv[2]==='timing'){
 const app=await start(process.argv[3]||'tauri',+(process.argv[4]||10000),'timing')
 try{
  await sleep(700)
  console.log(JSON.stringify([app.ready,app.paint,await app.run(`[window.events,performance.getEntriesByType('navigation').map(t=>[t.domContentLoadedEventEnd,t.loadEventEnd]),performance.getEntriesByType('paint').map(t=>[t.name,t.startTime]),performance.getEntriesByType('resource').filter(e=>e.name.includes('tiles/')).map(e=>[Math.round(e.startTime),Math.round(e.responseEnd)]).filter((_,i)=>i%6===0)]`)]))
 }finally{await app.close()}
}

// 三版共用 DOM 探针。对比时按实际可见的簇计数求和，避免把索引完成当成地图已画好。
async function observeMap(n) {
  let tiles, markers, count, clusters
  const paint = new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(performance.now()))))
  const t0 = performance.now()
  while (performance.now()-t0<8000) {
    if (!tiles) {
      const imgs = document.querySelectorAll('.leaflet-tile')
      if (imgs.length===35 && [...imgs].every(i=>i.complete && i.naturalWidth && i.classList.contains('leaflet-tile-loaded'))) tiles=performance.now()
    }
    if (!markers) {
      const badges = document.querySelectorAll('.cluster-badge')
      clusters = badges.length
      count = [...badges].reduce((s,el)=>s+Number(el.textContent),document.querySelectorAll('.fp-marker').length)
      if (count===n) markers=performance.now()
    }
    if(tiles && markers && performance.getEntriesByName('first-contentful-paint').length) break
    await new Promise(resolve=>setTimeout(resolve,8))
  }
  const both = await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(performance.now()))))
  return {tiles,markers,count,clusters,both,paint:await paint,fcp:performance.getEntriesByName('first-contentful-paint')[0]?.startTime,
    viewport:[innerWidth,innerHeight],end:performance.now()}
}
async function compareBuild(kind,index) {
  const a = await start(kind,10000,index)
  try {
    const {ready,begin,pid,errors,samples,run}=a
    if (!samples.markers || !samples.tiles || !samples.fcp) throw Error('地图不完整 '+JSON.stringify(samples))
    await sleep(Math.max(150,2200-(performance.now()-begin)))
    const memory=JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-File',path.join(import.meta.dirname,'memory.ps1'),String(pid)],{encoding:'utf8'}))
    const interaction=await drag(a)
    const snapshot=await run("Math.round(performance.getEntriesByType('resource').find(r=>r.name.endsWith('/snapshot'))?.duration)||null")
    const result={kind,index,ready,...samples,snapshot,...memory,...interaction,errors:errors.slice(0,3)}
    console.log(JSON.stringify(result))
    fs.appendFileSync(path.join(scratch,'comparison.jsonl'),JSON.stringify(result)+'\n')
  } finally { await a.close() }
}
if (process.argv[2]==='compare') {
  const order=process.argv[4]?.split(',')||['electron','baseline','tauri']
  for (let i=0;i<Number(process.argv[3]||3);i++) {
    for (const kind of order) await compareBuild(kind,i)
    order.push(order.shift())
  }
}

// 单独验证大册交互，不把打开抽屉等操作掺入启动测量。
if (process.argv[2]==='large') {
  const db = new DatabaseSync(path.join(seed(10000),'data/travel.db'))
  db.exec(`BEGIN;
    INSERT INTO users(username,password_hash,created_at) VALUES ('切册测试','','2025-01-01');
    INSERT INTO footprints(user_id,title,lat,lng,visit_date,created_at,updated_at)
      SELECT 2,title,lat,lng,visit_date,created_at,updated_at FROM footprints WHERE user_id=1 AND id<=1600;
    INSERT INTO footprints(user_id,title,lat,lng,visit_date,created_at,updated_at)
      VALUES (2,'同址一',43,92,'2025-02-01','2025-01-01','2025-01-01'),
      (2,'同址二',43,92,'2025-02-02','2025-01-01','2025-01-01');
    CREATE TABLE IF NOT EXISTS local_book (slot INTEGER PRIMARY KEY,book_id INTEGER NOT NULL);
    INSERT OR REPLACE INTO local_book VALUES(1,1); COMMIT;`)
  db.close()
  const app=await start('tauri',10000,'large')
  const {run,send,until,root,errors}=app
  try{
    const wait=expr=>until(()=>run(expr))
    const click=selector=>run('document.querySelector('+JSON.stringify(selector)+').click();true')
    const count="([...document.querySelectorAll('.cluster-badge')].reduce((n,b)=>n+Number(b.textContent),document.querySelectorAll('.fp-marker').length))"
    const choose=async id=>{
      await run("if(!document.querySelector('.book-switch select'))document.querySelector('.local-books').click();true")
      await wait("document.querySelector('.book-switch select:not(:disabled)')!=null")
      await run(`(()=>{const s=document.querySelector('.book-switch select');s.value='${id}';s.dispatchEvent(new Event('change',{bubbles:true}));return true})()`)
      await wait("document.querySelector('.nav-badge')?.textContent==='"+(id===1?10000:1602)+"'")
    }
    await wait(count+'===10000')
    await sleep(900)
    console.log('map',await run("[document.querySelectorAll('.cluster-badge').length,!!document.createElement('canvas').getContext('webgl2')]"))
    fs.writeFileSync(path.join(root,'large.jpg'),Buffer.from((await send('Page.captureScreenshot',{format:'jpeg',quality:85})).data,'base64'))
    await click('[title=足迹册]')
    await wait("!!document.querySelector('.tl-card')")
    await sleep(300)
    await run("document.querySelector('.tl-list').scrollTop=1e6;true")
    await wait("[...document.querySelectorAll('.tl-title')].some(t=>t.textContent==='旅行 11')")
    console.log('last row and mounted rows',await run("[[...document.querySelectorAll('.tl-title')].at(-1).textContent,document.querySelectorAll('.tl-card').length]"))
    const year=y=>run(`[...document.querySelectorAll('.chip-row:first-child button')].find(b=>b.textContent.trim()==='${y}').click();true`)
    await year('2026')
    await wait("document.querySelector('.map-root').dataset.markerCount>0&&+document.querySelector('.map-root').dataset.markerCount<12")
    await year('全部年份')
    await year('2026')
    await sleep(120)
    if(await run(count)>11)throw Error('stale worker')
    await year('全部年份')
    await wait(count+'===10000')
    await click('[title=收起足迹册]')
    console.log('filter and cancellation OK')
    await choose(2)
    await wait(count+'===1602')
    await run("if(document.querySelector('.book-switch select'))document.querySelector('.local-books').click();true")
    await run(`[...document.querySelectorAll('.cluster-wrap')].find(m=>m.title==='2 条足迹' && m.getBoundingClientRect().left<500).click();true`)
    await sleep(380)
    console.log('spider overlay',await run("[document.querySelectorAll('.leaflet-overlay-pane path').length,document.querySelectorAll('.leaflet-cluster-spider-leg').length,document.querySelectorAll('.fp-marker').length]"))
    await wait("document.querySelectorAll('.leaflet-overlay-pane path').length===2")
    await sleep(400)
    await run("document.querySelector('.map-root').click();true")
    await wait("document.querySelectorAll('.leaflet-overlay-pane path').length===0")
    await sleep(450)
    await choose(1)
    await wait(count+'===10000')
    await run("if(document.querySelector('.book-switch select'))document.querySelector('.local-books').click();true")
    await run(`[...document.querySelectorAll('.cluster-wrap')].sort((a,b)=>+b.textContent- +a.textContent)[0].click();true`)
    await wait("+document.querySelector('.zoom-range').value>5")
    await sleep(600)
    console.log('switch, spiderfy and click zoom OK',await run("document.querySelector('.zoom-range').value"))
    await run("const z=document.querySelector('.zoom-range');z.value='4.75';z.dispatchEvent(new Event('input',{bubbles:true}));true")
    await sleep(850)
    await wait(count+'===10000')
    if(errors.length)throw Error(errors.slice(0,3).join(' '))
    console.log('zoom back, all 10000 OK')
  }catch(e){console.log(errors.slice(0,3),await run("document.body.innerText.slice(-200)"));throw e}
  finally{await app.close()}
}

if (process.argv[2]==='preview-large') {
  const target=path.join(process.env.LOCALAPPDATA,'ManjiLab','ten-thousand')
  if(!fs.existsSync(target)){
    const isolated=seed(10000)
    const db=new DatabaseSync(path.join(isolated,'data/travel.db'))
    db.exec("UPDATE users SET username='万条足迹 · 本地测试' WHERE id=1")
    db.close()
    fs.cpSync(isolated,target,{recursive:true,errorOnExist:true,force:false})
  }
  console.log(target)
}
