// 用每级聚类的首个点作为固定搜索中心。坐标来自 Leaflet 在最高聚类级的像素投影。
// 与 MarkerClusterGroup 的插入规则一致：已有簇优先于单点，距离相同按格子和入格顺序。
export const FIRST = 3;
export const LAST = 13;
export const RADIUS = 46;

export function buildIndex(xy) {
  const size = xy.length / 2;
  const levels = [];
  const next = new Int32Array(size);
  const promoted = new Int32Array(size);
  const cells = new Map();
  // 最高级的世界宽 2^21 px。每行预留足够的列和相邻格子。
  const stride = Math.ceil(2 ** (LAST + 8) / RADIUS) + 4;
  for (let z = LAST; z >= FIRST; z--) {
    const higher = levels[z + 1];
    const owners = levels[z] = new Int32Array(size);
    const radius = RADIUS * 2 ** (LAST - z);
    const maxD2 = radius * radius;
    cells.clear();
    promoted.fill(0);
    for (let i = 0; i < size; i++) {
      // 若在更高一级已经合并，整个子簇都继承其首个点的父簇。
      let owner = higher && higher[i] !== i ? owners[higher[i]] : -1;
      if (owner === -1) {
        const x = xy[2*i], y = xy[2*i+1];
        const key = Math.floor(y / radius) * stride + Math.floor(x / radius);
        let best = maxD2, bestCell = Infinity;
        let grouped = false;
        for (let row = key - stride; row <= key + stride; row += stride) {
          for (let cell = row - 1; cell <= row + 1; cell++) {
            for (let j = cells.get(cell); j >= 0; j = next[j]) {
              const cluster = promoted[j] !== 0;
              if (grouped && !cluster) continue;
              const dx = xy[2*j] - x, dy = xy[2*j+1] - y;
              const dist = dx*dx + dy*dy;
              if (dist > maxD2) continue;
              if (cluster === grouped) {
                if (dist > best) continue;
                if (dist === best && (cell > bestCell || (cell === bestCell &&
                    (cluster ? promoted[j] > promoted[owner] : j > owner)))) continue;
              }
              owner = j;
              grouped = cluster;
              best = dist;
              bestCell = cell;
            }
          }
        }
        if (owner === -1) {
          owner = i;
          next[i] = cells.get(key) ?? -1;
          cells.set(key, i);
        }
      }
      if (owner !== i && !promoted[owner]) promoted[owner] = i;
      owners[i] = owner;
    }
  }
  return levels;
}

// 只计算当前缩放级的显示中心。使用 Float64 累计，已知原始点顺序保持不变。
export function groupsAt(points, owners) {
  const groups = [];
  for (let i = 0; i < points.length; i++) {
    const {lat, lng} = points[i];
    const anchor = owners ? owners[i] : i;
    const g = groups[anchor];
    if (g) {
      g.lat += lat;
      g.lng += lng;
      g.count++;
    } else {
      groups[anchor] = {anchor, count: 1, lat, lng};
    }
  }
  const nodes = [];
  for (const g of groups) {
    if (!g) continue;
    g.lat /= g.count;
    g.lng /= g.count;
    nodes.push(g);
  }
  return nodes;
}
