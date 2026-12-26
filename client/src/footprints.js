// 与服务端 ORDER BY visit_date DESC, id DESC 一致。筛选保序，连线从末尾读起。
export function newestFirst(a, b) {
  return (b.visitDate || '').localeCompare(a.visitDate || '') || b.id - a.id;
}

export function upsertSorted(list, fp) {
  const previous = list.findIndex((item) => item.id === fp.id);
  const next = list.slice();
  if (previous !== -1) {
    if (list[previous].visitDate === fp.visitDate) {
      next[previous] = fp;
      return next;
    }
    next.splice(previous, 1);
  }
  const index = next.findIndex((item) => newestFirst(fp, item) < 0);
  next.splice(index === -1 ? next.length : index, 0, fp);
  return next;
}

export function applyRouteSelection(list, selected, modes) {
  let next = list;
  for (let i = 0; i < list.length; i++) {
    const fp = list[i];
    const inRoute = selected.has(fp.id);
    const hasMode = modes != null && Object.prototype.hasOwnProperty.call(modes, fp.id);
    const routeMode = hasMode ? modes[fp.id] : fp.routeMode;
    if ((fp.inRoute !== false) === inRoute && fp.routeMode === routeMode) continue;
    if (next === list) next = list.slice();
    next[i] = { ...fp, inRoute, ...(hasMode ? { routeMode } : {}) };
  }
  return next;
}

export function numberRoute(ordered, selected) {
  const ranks = new Map();
  for (const fp of ordered) {
    if (selected.has(fp.id)) ranks.set(fp.id, ranks.size + 1);
  }
  return ranks;
}
