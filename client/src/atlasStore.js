import { api } from './api.js';

// 每个实例绑定固定册号，排队中的保存绝不能跟着界面切换到别的册子。
export function atlasStore(bookId, demoMarks) {
  let revision = 0;
  let pending = Promise.resolve();
  let conflict = false;
  return {
    async load() {
      await pending.catch(() => {});
      if (demoMarks) return demoMarks.get(bookId) ?? null;
      const data = await api.readAtlas(bookId);
      revision = data.revision;
      conflict = false;
      return data.marks;
    },
    save(marks) {
      const snapshot = { ...marks };
      if (demoMarks) {
        demoMarks.set(bookId, snapshot);
        return Promise.resolve();
      }
      pending = pending.catch(() => {}).then(async () => {
        if (conflict) throw new Error('图志已经变化，请重新载入');
        try {
          revision = (await api.saveAtlas(bookId, snapshot, revision)).revision;
        } catch (err) {
          if (err.status === 409) conflict = true;
          throw err;
        }
      });
      return pending;
    },
  };
}
