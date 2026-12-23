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
  return { ...fields, inRoute: fields.inRoute === '1', id: existing?.id ?? nextId++, photos };
}
