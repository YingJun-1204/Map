// 轻量防护工具：固定窗口限流 + 内存 TTL 缓存（单进程，无第三方依赖）

/** 每个 IP 独立计数的固定窗口限流中间件 */
export function createRateLimiter({ windowMs, max, message = '请求过于频繁，请稍后再试' }) {
  const buckets = new Map();
  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of buckets) if (bucket.resetAt <= now) buckets.delete(key);
  }, Math.min(windowMs, 60_000));
  sweeper.unref?.();

  return function rateLimit(req, res, next) {
    const key = req.ip || req.socket?.remoteAddress || 'unknown';
    const now = Date.now();
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    const remaining = Math.max(0, max - bucket.count);
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    if (bucket.count > max) {
      res.setHeader('Retry-After', String(Math.ceil((bucket.resetAt - now) / 1000)));
      return res.status(429).json({ error: message });
    }
    return next();
  };
}

/** 简单的 TTL 缓存：超出容量时淘汰最早写入的条目（Map 保持插入顺序） */
export function createTtlCache({ ttlMs, max = 300 }) {
  const store = new Map();
  return {
    get(key) {
      const entry = store.get(key);
      if (!entry) return undefined;
      if (entry.exp <= Date.now()) {
        store.delete(key);
        return undefined;
      }
      return entry.value;
    },
    set(key, value) {
      if (!store.has(key) && store.size >= max) store.delete(store.keys().next().value);
      store.set(key, { value, exp: Date.now() + ttlMs });
    },
    clear() {
      store.clear();
    },
    get size() {
      return store.size;
    },
  };
}