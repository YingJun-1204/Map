import { RoutePainter, iconPaths } from './routePainter.js';
import { greatCirclePoints } from './routes.js';

// 以整个世界宽度为单位缓存球面墨卡托坐标。按南北边界排序，平移时只展开可见带内的路径。
const painter = new RoutePainter();
const projectY = lat => {
  const sin = Math.sin(Math.max(-85.0511287798, Math.min(85.0511287798,lat))*Math.PI/180);
  return 0.5-Math.log((1+sin)/(1-sin))/(4*Math.PI);
};
function index(leg) {
  const coords = leg.mode === 'plane' ? greatCirclePoints(leg.from,leg.to,48) : [leg.from,leg.to];
  const projected = new Float64Array(coords.length*2);
  let min=Infinity, max=-Infinity;
  coords.forEach(({lat,lng},i)=>{
    projected[2*i] = lng/360+0.5;
    const y = projected[2*i+1] = projectY(lat);
    min=Math.min(min,y); max=Math.max(max,y);
  });
  return {index:leg.index,mode:leg.mode,projected,min,max};
}
self.onmessage = ({data}) => {
  const {legs, zoom, w, h, dpr, left, top, theme, playing, id} = data;
  if (legs) painter.legs=legs.map(index).sort((a,b)=>a.min-b.min);
  const scale=256*2**zoom;
  const visibleLegs=[];
  for(const l of painter.legs) {
    if(l.min*scale>top+h+130) break;
    if(l.max*scale>=top-130) visibleLegs.push(l);
  }
  visibleLegs.sort((a,b)=>a.index-b.index);
  const canvas=new OffscreenCanvas(Math.round(w*dpr),Math.round(h*dpr));
  const ctx=canvas.getContext('2d');
  Object.assign(painter,{ctx,canvas,theme,w,h,dpr,left,top,visibleLegs,playing,
    playIndex:-1,backgroundOnly:playing,origin:{x:0,y:0},startedAt:0,
    icons:iconPaths(),viewDirty:true,map:{getZoom:()=>zoom}});
  painter.draw(0);
  const bitmap=canvas.transferToImageBitmap();
  for(const l of visibleLegs) l.copies=null;
  self.postMessage({id,bitmap},[bitmap]);
}
