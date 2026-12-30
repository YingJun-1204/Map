// 使用项目真实 Leaflet 插件作为对照，在隔离的无头 Edge 内核对每个点的归属和显示中心。
import { launchBrowser } from '../scripts/cdp.mjs';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';
const resources = new Map([
  ['/leaflet.js','node_modules/leaflet/dist/leaflet.js'],
  ['/plugin.js','node_modules/leaflet.markercluster/dist/leaflet.markercluster.js'],
  ['/index.js','src/clusterIndex.js']
]);
const server = createServer((req,res)=>{
  if (req.url === '/') {
    res.setHeader('Content-Type','text/html');
    res.end('<div id="map" style="width:1344px;height:822px"></div><script src="/leaflet.js"></script><script src="/plugin.js"></script>');
  } else if (resources.has(req.url)) {
    res.setHeader('Content-Type','text/javascript');
    res.end(readFileSync(new URL('../client/'+resources.get(req.url),import.meta.url)));
  } else res.writeHead(204).end();
}).listen(0,'127.0.0.1');
await once(server,'listening');
let browser;
try {
  browser = await launchBrowser({port:9576});
  await browser.navigate('http://127.0.0.1:'+server.address().port);
  for(const mode of ['random','dense','ties','world']) {
    const result=await browser.eval('('+compare.toString()+')('+JSON.stringify(mode)+')');
    console.log(mode,result);
    assert.equal(result.bad,0);
    assert.ok(result.delta<1e-8);
  }
  assert.deepEqual(browser.errors,[]);
} finally {await browser?.close();server.close()}
async function compare(mode) {
  const {buildIndex,groupsAt}=await import('/index.js');
  const map=L.map('map',{minZoom:3,maxZoom:18,zoomSnap:0.25}).setView([35,105],4.75);
  const tree=L.markerClusterGroup({disableClusteringAtZoom:14,maxClusterRadius:46}).addTo(map);
  const size=mode==='random'?10000:2100;
  let r=1;
  const rand=()=> (r=r*16807%2147483647)/2147483647;
  const points=[], xy=new Float64Array(size*2);
  for(let i=0;i<size;i++){
    let ll=L.latLng(23+rand()*18,99+rand()*22);
    if(mode==='world')ll=L.latLng(rand()*180-90,rand()*360-180);
    if(mode==='dense')ll=L.latLng(33+(i%13===0?0:rand()*.3),117+(i%13===0?0:rand()*.3));
    if(mode==='ties')ll=map.unproject([1000000+(i%50)*23,900000+Math.floor(i/50)*46],13);
    const {x,y}=map.project(ll,13);xy[2*i]=x;xy[2*i+1]=y;
    points.push(ll);
  }
  const t=performance.now();
  const old=points.map(ll=>L.marker(ll,{icon:L.divIcon()}));tree.addLayers(old,true);
  const t2=performance.now();
  const levels=buildIndex(xy);
  const t3=performance.now();
  let bad=0,delta=0;
  for(let z=3;z<=13;z++){
    const ids=new Map();
    const grouped=groupsAt(points,levels[z]);
    for(let i=0;i<size;i++){
      let p=old[i];
      while(p.__parent && p.__parent._zoom>=z)p=p.__parent;
      if(!ids.has(p))ids.set(p,i);
      if(ids.get(p)!==levels[z][i])bad++;
    }
    if(ids.size!==grouped.length)bad++;
    for(const g of grouped){
      let p=old[g.anchor];
      while(p.__parent && p.__parent._zoom>=z)p=p.__parent;
      const ll=p.getLatLng();
      delta=Math.max(delta,Math.abs(g.lat-ll.lat),Math.abs(g.lng-ll.lng));
      if(g.count!==(p.getChildCount?.()||1))bad++;
    }
  }
  map.remove();
  return {size,bad,delta,oldMs:Math.round(t2-t),indexMs:Math.round(t3-t2)};
}
