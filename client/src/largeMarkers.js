import L from 'leaflet';
import { FIRST, LAST, groupsAt } from './clusterIndex.js';

// 大册只保留按原始下标索引的簇归属。缩放复用索引，拖动只增减视口周围的标记。
export function mountLargeMarkers({ map, points, pin, forget, clusterIcon, spider, ready, fallback }) {
  let worker;
  let levels;
  let zoom;
  let nodes;
  let expanded;
  let disposed = false;
  const visible = new Map();

  function collapse() {
    if (!expanded) return;
    const { ids, marker } = expanded;
    expanded = null;
    spider.clearLayers();
    for (const id of ids) forget(id);
    marker.setOpacity(1);
  }

  function expand(node, marker) {
    collapse();
    const members = [];
    const bounds = L.latLngBounds([]);
    const owners = levels[zoom];
    for (let i = 0; i < owners.length; i++) {
      if (owners[i] !== node.anchor) continue;
      members.push(i);
      bounds.extend([points[i].lat, points[i].lng]);
    }
    // 在最高聚合级仍无法分离的同址点，点击时才由原插件展开。
    if (members.every(i => levels[LAST][i] === node.anchor)) {
      const pins = members.map(i => pin(points[i]));
      expanded = { marker, ids: members.map(i => points[i].id) };
      marker.setOpacity(0);
      spider.addLayers(pins, true);
      const parent = spider.getVisibleParent(pins[0]);
      if (parent?.spiderfy) parent.spiderfy();
      else collapse();
      return;
    }
    let target = map.getBoundsZoom(bounds);
    if (target <= map.getZoom()) target = map.getZoom() + 1;
    else {
      // 不超过能拆开该簇内所有子簇的最小整数级。
      let z = zoom + 1;
      while (z < target && z <= LAST && members.some(i => levels[z][i] !== i)) z++;
      target = Math.min(z, target);
    }
    map.setView(bounds.getCenter(), target);
  }

  function remove(anchor, entry) {
    if (expanded?.marker === entry.marker) collapse();
    entry.marker.remove();
    if (entry.id != null) forget(entry.id);
    visible.delete(anchor);
  }

  function render() {
    if (!levels || disposed) return;
    const nextZoom = Math.max(FIRST, Math.min(LAST + 1, Math.round(map.getZoom())));
    if (nextZoom !== zoom) {
      for (const [anchor, entry] of visible) remove(anchor, entry);
      zoom = nextZoom;
      nodes = groupsAt(points, levels[zoom]);
    }
    const bounds = map.getBounds().pad(0.5);
    const west = bounds.getWest(), east = bounds.getEast();
    const north = bounds.getNorth() >= 85.0511287798 ? 90 : bounds.getNorth();
    const south = bounds.getSouth() <= -85.0511287798 ? -90 : bounds.getSouth();
    const contains = ({lat,lng}) => lng >= west && lng <= east && lat >= south && lat <= north;
    for (const [anchor, entry] of visible) {
      if (!contains(entry.node)) remove(anchor, entry);
    }
    for (const node of nodes) {
      if (!contains(node) || visible.has(node.anchor)) continue;
      const { lat, lng, anchor, count } = node;
      if (count === 1) {
        const fp = points[anchor];
        visible.set(anchor, {node, id: fp.id, marker: pin(fp).addTo(map)});
      } else {
        const marker = L.marker([lat, lng], {
          icon: clusterIcon(count), title: count + ' 条足迹',
        });
        marker.on('click keypress', e => {
          if (e.type === 'click' || e.originalEvent?.key === 'Enter') expand(node, marker);
        });
        visible.set(anchor, {node, marker: marker.addTo(map)});
      }
    }
  }

  function dispose() {
    disposed = true;
    worker?.terminate();
    map.off('moveend zoomend', render);
    spider.off('unspiderfied', collapse);
    collapse();
    for (const [anchor, entry] of visible) remove(anchor, entry);
  }

  map.on('moveend zoomend', render);
  spider.on('unspiderfied', collapse);
  // 只发送投影坐标。标题、私人照片和笔记始终留在页面侧。
  const xy = new Float64Array(points.length * 2);
  for (let i = 0; i < points.length; i++) {
    const p = map.project([points[i].lat, points[i].lng], LAST);
    xy[2*i] = p.x;
    xy[2*i+1] = p.y;
  }
  const fail = () => {
    if (!disposed) {
      dispose();
      fallback();
    }
  };
  try {
    worker = new Worker(new URL('./cluster.worker.js', import.meta.url), { type: 'module' });
    worker.onerror = e => { e.preventDefault(); fail(); };
    worker.onmessageerror = fail;
    worker.onmessage = ({ data }) => {
      if (disposed) return;
      worker.terminate();
      levels = data;
      render();
      ready(points.length);
    };
    worker.postMessage(xy, [xy.buffer]);
  } catch {
    queueMicrotask(fail);
  }
  // 空间索引只依赖点的顺序和位置。原地替换对象引用，只有图钉外观改变才换节点。
  dispose.refresh = (next, signature) => {
    if (disposed || expanded || next.length !== points.length) return false;
    for (let i=0;i<next.length;i++) {
      const old=points[i], fp=next[i];
      if (old.id!==fp.id || old.lat!==fp.lat || old.lng!==fp.lng) return false;
    }
    let dirty=false;
    for (let i=0;i<next.length;i++) {
      const old=points[i], fp=next[i];
      if (fp===old) continue;
      points[i]=fp;
      const entry=visible.get(i);
      if (entry?.id===fp.id && signature(old)!==signature(fp)) {
        remove(i,entry);
        dirty=true;
      }
    }
    if (dirty) render();
    return true;
  };
  return dispose;
}
