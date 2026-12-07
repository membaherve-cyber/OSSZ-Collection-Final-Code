const MAX_BUCKETS = 10_000;
const namespaces = new Map();

function getStore(ns) {
  let store = namespaces.get(ns);
  if (!store) {
    store = new Map();
    namespaces.set(ns, store);
  }
  return store;
}

/**
 * Bounded in-memory sliding-window rate limiter with opportunistic pruning.
 */
export function checkRateLimit(namespace, key, limit, windowMs) {
  const safeLimit = Math.max(1, Math.trunc(Number(limit) || 1));
  const now = Date.now();
  const store = getStore(namespace);

  if (store.size >= MAX_BUCKETS) {
    for (const [k, bucket] of store) {
      if (now >= bucket.resetAt) store.delete(k);
    }
    while (store.size >= MAX_BUCKETS) {
      const oldest = store.keys().next().value;
      if (oldest === undefined) break;
      store.delete(oldest);
    }
  }

  const normKey = String(key ?? "unknown").slice(0, 200);
  const existing = store.get(normKey);
  if (!existing || now >= existing.resetAt) {
    store.set(normKey, { count: 1, resetAt: now + windowMs });
    return {
      allowed: true,
      limit: safeLimit,
      remaining: Math.max(0, safeLimit - 1),
      retryAfterSec: 0,
      resetAt: now + windowMs,
    };
  }

  existing.count += 1;
  if (existing.count > safeLimit) {
    return {
      allowed: false,
      limit: safeLimit,
      remaining: 0,
      retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
      resetAt: existing.resetAt,
    };
  }

  return {
    allowed: true,
    limit: safeLimit,
    remaining: Math.max(0, safeLimit - existing.count),
    retryAfterSec: 0,
    resetAt: existing.resetAt,
  };
}

export function resetRateLimits(namespace = null) {
  if (namespace) namespaces.delete(namespace);
  else namespaces.clear();
}
