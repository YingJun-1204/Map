// 体验数据仅由当前页面持有。表单关闭时会释放预览 URL，这里单独管理保存后的图片。
let nextId = Date.now();

export function releaseDemoPhotos(photos) {
  for (const photo of photos) {
    if (photo.url.startsWith('blob:')) URL.revokeObjectURL(photo.url);
    if (photo.thumbUrl?.startsWith('blob:')) URL.revokeObjectURL(photo.thumbUrl);
  }
}

export function saveDemoFootprint({ fields, newFiles, removePhotoIds }, existing) {
  const removed = new Set(removePhotoIds);
  const previous = existing?.photos || [];
  const photos = previous.filter((p) => !removed.has(p.id));
  for (const { file, thumb } of newFiles) {
    photos.push({
      id: nextId++, name: file.name, url: URL.createObjectURL(file),
      thumbUrl: thumb ? URL.createObjectURL(thumb) : '',
    });
  }
  releaseDemoPhotos(previous.filter((p) => removed.has(p.id)));
  return { ...existing, ...fields, inRoute: fields.inRoute === '1', id: existing?.id ?? nextId++, photos };
}

// 只保存未打开册子的临时数据，当前册继续沿用地图中的响应式足迹列表。
export function createDemoBooks() {
  const saved = new Map();
  let current = { id: 1, name: '我的足迹' };
  let books = [current];
  const state = () => ({ current, books });
  const release = list => list.forEach(fp => releaseDemoPhotos(fp.photos));

  function change(action, { id, name }, list) {
    if (action === 'rename' || action === 'create') {
      if (!name || Array.from(name).length > 32 || /[\x00-\x1f]/.test(name)) throw new Error('请输入 1–32 个字符的足迹册名称');
      if (books.some(b => b.name.toLowerCase() === name.toLowerCase())) throw new Error('已有同名足迹册，请换个名称');
      if (action === 'rename') {
        current = { id: current.id, name };
        books = books.map(b => b.id === current.id ? current : b);
        return { bookState: state() };
      }
      id = nextId++;
      books = [...books, { id, name }];
    }
    if (action === 'remove') {
      if (books.length < 2) throw new Error('至少保留一本足迹册');
      const i = books.indexOf(current);
      id = (books[i + 1] || books[i - 1]).id;
      books = books.filter(b => b !== current);
      release(list);
    } else saved.set(current.id, list);
    current = books.find(b => b.id === id);
    const footprints = saved.get(id) || [];
    saved.delete(id);
    return { bookState: state(), footprints };
  }
  return { state, change, dispose: () => saved.forEach(release) };
}
