type Distance = (lat1:number,lng1:number,lat2:number,lng2:number) => number
export const geo: {distance?:Distance} = {}
export async function initGeo() {
  if (typeof WebAssembly === 'undefined') return
  try {
    const res = await fetch('/manji-geo.wasm')
    if (!res.ok) return
    const {instance} = await WebAssembly.instantiate(await res.arrayBuffer())
    const distance = instance.exports.distance as Distance
    if (Math.abs(distance(0,179,0,-179)-222.390160467)<1e-8) geo.distance = distance
  } catch { /* 无 WASM 时保留 JS 路径 */ }
}
