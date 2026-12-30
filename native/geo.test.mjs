import {readFileSync} from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {haversineKm,autoRouteMode} from '../client/src/routes.js';
import {geo} from '../client/src/geo.ts';
import {normalize} from '../client/src/nativePlaces.js';

test('真实 WASM 和 JS 回退在坐标边界、路线距离和交通推荐上保持一致',async()=>{
 const {instance}=await WebAssembly.instantiate(readFileSync(new URL('../client/public/manji-geo.wasm',import.meta.url)));
 const {distance}=instance.exports;
 let seed=107;
 const next=()=> (seed=seed*16807%2147483647)/2147483647;
 let max=0;
 const pairs=[[90,30,-90,30],[0,0,0,180],[31.2,121,31.2,121],[10,179,10,-179]];
 for(let i=0;i<10000;i++)pairs.push([next()*180-90,next()*360-180,next()*180-90,next()*360-180]);
 for(const [lat,lng,y,x] of pairs){
   const a={lat,lng},b={lat:y,lng:x};
   const js=haversineKm(a,b);
   geo.distance=distance;
   const rust=haversineKm(a,b);
   delete geo.distance;
   max=Math.max(max,Math.abs(js-rust));
   assert.equal(autoRouteMode(js),autoRouteMode(rust));
 }
 console.log('max km delta',max);
 assert.ok(max<1e-7);
});

test('本地地图服务响应保留原有地点字段与坐标转换',()=>{
 const locationBefore=globalThis.location;
 try{
  globalThis.location={href:'http://tauri.localhost/'};
  const path='/api/search?q=上海';
  const amap=normalize({provider:'amap',raw:{pois:[{name:'上海',location:'121.49,31.2',pname:'上海市'}]}},path);
  assert.equal(amap.results[0].city,'上海市');
  const p=normalize({provider:'photon',raw:{features:[{geometry:{coordinates:[121.49,31.2]},properties:{name:'上海',state:'SH',countrycode:'CN'}}]}},path);
  assert.notEqual(p.results[0].lng,121.49);
  assert.equal(p.results[0].province,'上海市');
  assert.equal(normalize({reverseData:{status:'1',regeocode:{formatted_address:'上海外滩'}}},path).result.address,'上海外滩');
 }finally{globalThis.location=locationBefore}
});
