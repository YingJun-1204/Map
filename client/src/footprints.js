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

export function routeChanges(list, selected, modes) {
  const changes = [];
  for (const fp of list) {
    const inRoute = selected.has(fp.id);
    const current = fp.routeMode || 'auto';
    const routeMode = inRoute ? (modes[fp.id] || current) : current;
    if ((fp.inRoute !== false) !== inRoute || current !== routeMode) {
      changes.push({ id: fp.id, revision: fp.revision, inRoute, routeMode });
    }
  }
  return changes;
}

export function applyRouteChanges(list, changes, updatedAt) {
  if (!changes.length) return list;
  const byId = new Map(changes.map(item => [item.id, item]));
  return list.map(fp => {
    const item = byId.get(fp.id);
    if (!item || item.revision !== fp.revision) return fp;
    return { ...fp, inRoute: item.inRoute, routeMode: item.routeMode,
      ...(updatedAt ? { updatedAt, revision: fp.revision + 1 } : {}) };
  });
}

export function numberRoute(ordered, selected) {
  const ranks = new Map();
  for (const fp of ordered) {
    if (selected.has(fp.id)) ranks.set(fp.id, ranks.size + 1);
  }
  return ranks;
}
