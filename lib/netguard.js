// Guards every outbound fetch the agent makes to a URL it didn't pick itself (URLs come from the
// model's plan, search results and redirects, all of which an attacker can influence).
//   - https only, default port only, no credentials in the URL
//   - the host must resolve only to public addresses: no loopback, private ranges, link-local
//     (cloud metadata at 169.254.169.254), CGNAT, multicast or reserved space
//   - redirects are followed by hand, at most 5, and each hop is checked again
//   - bodies are read up to a byte cap, so a huge page can't exhaust memory
// The DNS answer is checked right before the request. A rebinding attacker could still race the
// second lookup Node does inside fetch; for this tool (no secrets reachable from the box but the
// model key, which never goes into these requests) that residual risk is accepted and noted in
// the README.

import dns from 'node:dns/promises';
import net from 'node:net';

export const MAX_BODY_BYTES = 2 * 1024 * 1024;

export class BlockedUrlError extends Error {
  constructor(msg) {
    super(msg);
    this.name = 'BlockedUrlError';
  }
}

export function isPublicIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return false;
    if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
    if (a === 169 && b === 254) return false; // link-local, cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 192 && b === 0) return false; // 192.0.0.0/24 and 192.0.2.0/24
    if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
    if (a === 198 && b === 51) return false;
    if (a === 203 && b === 0) return false;
    if (a >= 224) return false; // multicast and reserved
    return true;
  }
  if (net.isIPv6(ip)) {
    const x = ip.toLowerCase();
    if (x === '::' || x === '::1') return false;
    const mapped = x.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPublicIp(mapped[1]);
    if (/^f[cd]/.test(x)) return false; // unique local
    if (/^fe[89ab]/.test(x)) return false; // link-local
    if (/^ff/.test(x)) return false; // multicast
    if (x.startsWith('2001:db8')) return false; // documentation
    if (x.startsWith('64:ff9b')) return false; // NAT64 can reach IPv4 private space
    return true;
  }
  return false;
}

// Throws BlockedUrlError unless the URL is safe to fetch. Returns the parsed URL.
export async function assertPublicUrl(raw, { lookup = dns.lookup } = {}) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new BlockedUrlError('not a valid URL');
  }
  if (u.protocol !== 'https:') throw new BlockedUrlError('only https links are fetched');
  if (u.username || u.password) throw new BlockedUrlError('links with credentials are not fetched');
  if (u.port && u.port !== '443') throw new BlockedUrlError('only the default https port is fetched');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    if (!isPublicIp(host)) throw new BlockedUrlError('private or reserved address');
    return u;
  }
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || !host.includes('.')) {
    throw new BlockedUrlError('internal host name');
  }
  let addrs;
  try {
    addrs = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new BlockedUrlError('host does not resolve');
  }
  if (!addrs.length || addrs.some((a) => !isPublicIp(a.address))) throw new BlockedUrlError('host resolves to a private or reserved address');
  return u;
}

// fetch() for untrusted URLs. Same return shape as fetch, plus .finalUrl; follows up to 5 redirects.
export async function safeFetch(raw, { follow = true, timeoutMs = 20_000, headers = {}, lookup } = {}) {
  let url = raw;
  for (let hop = 0; hop <= 5; hop++) {
    await assertPublicUrl(url, { lookup });
    const res = await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    if (follow && res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      url = new URL(res.headers.get('location'), url).toString();
      await res.body?.cancel().catch(() => {});
      continue;
    }
    res.finalUrl = url;
    return res;
  }
  throw new BlockedUrlError('too many redirects');
}

// Read a response body as text, stopping at MAX_BODY_BYTES.
export async function readCapped(res, maxBytes = MAX_BODY_BYTES) {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  while (size < maxBytes) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  await reader.cancel().catch(() => {});
  return new TextDecoder().decode(Buffer.concat(chunks).subarray(0, maxBytes));
}
