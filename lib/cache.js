// A small disk cache for search results and fetched pages, so re-running research on an app
// (or two apps that share docs) doesn't pay for the same searches and fetches twice.
// One JSON file per entry under CACHE_DIR (default data/cache), keyed by a hash. TTL from
// CACHE_TTL_HOURS (default 24). CACHE=off disables it. Concurrent identical calls share one promise.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const inflight = new Map();
export const stats = { hits: 0, misses: 0 };

function dir() {
  return process.env.CACHE_DIR || (process.env.DATA_DIR ? path.join(process.env.DATA_DIR, '.cache') : path.join(ROOT, 'data', 'cache'));
}

export async function cached(kind, key, fn, { keep = () => true } = {}) {
  if (process.env.CACHE === 'off') return fn();
  const ttl = Number(process.env.CACHE_TTL_HOURS || 24) * 3600e3;
  const id = `${kind}-${crypto.createHash('sha256').update(key).digest('hex').slice(0, 32)}`;
  const f = path.join(dir(), `${id}.json`);
  try {
    const hit = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (Date.now() - hit.at < ttl) {
      stats.hits++;
      return hit.value;
    }
  } catch { /* miss */ }
  if (inflight.has(id)) return inflight.get(id);
  stats.misses++;
  const p = (async () => {
    const value = await fn();
    if (keep(value)) {
      try {
        fs.mkdirSync(dir(), { recursive: true });
        fs.writeFileSync(f, JSON.stringify({ at: Date.now(), value }));
      } catch { /* cache is best-effort */ }
    }
    return value;
  })().finally(() => inflight.delete(id));
  inflight.set(id, p);
  return p;
}
