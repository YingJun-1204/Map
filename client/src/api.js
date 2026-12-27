async function parseResponse(res) {
  const type = res.headers.get('content-type') || '';
  const data = type.includes('application/json') ? await res.json().catch(() => ({})) : {};
  if (!res.ok) {
    const err = new Error(data.error || `请求失败（${res.status}）`);
    err.status = res.status;
    if (res.status === 409 && data.latest) err.latest = data.latest;
    throw err;
  }
  return data;
}

let bookId;
const bookPath = window.manjiDesktop?.isDesktop ? '/api/local/book' : '/api/book';

async function request(path, { method = 'GET', body, book = bookId, signal } = {}) {
  const opts = { method, signal, credentials: 'same-origin', headers: {} };
  if (book) opts.headers['X-Manji-Book'] = String(book);
  if (body instanceof FormData) {
    opts.body = body;
  } else if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(path, opts);
  } catch {
    throw new Error('网络连接失败，请确认后端服务已启动');
  }
  return parseResponse(res);
}

export const api = {
  config: () => request('/api/config'),
  me: () => request('/api/auth/me'),
  login: (identifier, password) => request('/api/auth/login', { method: 'POST', body: { username: identifier, password } }),
  registerCode: (email) => request('/api/auth/register-code', { method: 'POST', body: { email } }),
  register: (payload) => request('/api/auth/register', { method: 'POST', body: payload }),
  resetCode: (email) => request('/api/auth/reset-code', { method: 'POST', body: { email } }),
  resetPassword: (email, code, newPassword) => request('/api/auth/reset-password', { method: 'POST', body: { email, code, newPassword } }),
  useBook: (id) => { bookId = id; },
  readAtlas: book => request('/api/atlas', { book }),
  saveAtlas: (book, marks, revision) => request('/api/atlas', { method: 'PUT', book, body: { marks, revision } }),
  newBook: (name) => request(bookPath + 's', { method: 'POST', body: { name } }),
  renameBook: (id, name) => request(`${bookPath}s/${id}`, { method: 'PATCH', body: { name } }),
  deleteBook: (id, confirmation) => request(`${bookPath}s/${id}`, { method: 'DELETE', body: confirmation }),
  switchBook: (id) => request(bookPath, { method: 'POST', body: { id } }),
  logout: sessionId => request('/api/auth/logout', { method: 'POST', body: { sessionId }, signal: AbortSignal.timeout(8000) }),
  storage: () => request('/api/account/storage'),
  accountSecurity: () => request('/api/account/security'),
  changePassword: (currentPassword, newPassword) => request('/api/account/password', { method: 'POST', body: { currentPassword, newPassword } }),
  bindEmailCode: (email) => request('/api/account/email-code', { method: 'POST', body: { email } }),
  bindEmail: (email, code) => request('/api/account/email', { method: 'POST', body: { email, code } }),
  listFootprints: () => request('/api/footprints'),
  createFootprint: (formData) => request('/api/footprints', { method: 'POST', body: formData }),
  updateFootprint: (id, formData) => request(`/api/footprints/${id}`, { method: 'PUT', body: formData }),
  setFootprintRoute: (id, inRoute, revision) => request(`/api/footprints/${id}/route`, { method: 'PATCH', body: { inRoute, revision } }),
  saveRoute: changes => request('/api/route', { method: 'PUT', body: { changes } }),
  deleteFootprint: (id) => request(`/api/footprints/${id}`, { method: 'DELETE' }),
  reverse: (lng, lat) => request(`/api/reverse?lng=${encodeURIComponent(lng)}&lat=${encodeURIComponent(lat)}`),
  tileCache: () => request('/api/local/tile-cache'),
  clearTileCache: () => request('/api/local/tile-cache', { method: 'DELETE' }),
  amapSettings: () => request('/api/settings/amap'),
  saveAmapKey: (key) => request('/api/settings/amap', { method: 'POST', body: { key } }),
  async search(q, signal) {
    let res;
    try {
      res = await fetch(`/api/search?q=${encodeURIComponent(q)}`, { signal, credentials: 'same-origin' });
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      throw new Error('网络连接失败，请确认后端服务已启动');
    }
    return parseResponse(res);
  },
};
