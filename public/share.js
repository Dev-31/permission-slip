// A guide packed into a link, so a guide researched live can be shared without a database.
// The guide is deflated and base64url-encoded into the URL's #fragment, which browsers never send
// to the server. A link anyone can make is untrusted input: unpack() caps its size, checks its
// shape, and the page renders it through the same escaping as every other guide.

const MAX_PACKED = 200_000; // characters of link
const MAX_JSON = 1_000_000; // bytes after inflating

const unb64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function pipe(bytes, stream) {
  const out = new Blob([bytes]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

export async function packGuide(g) {
  const bytes = await pipe(new TextEncoder().encode(JSON.stringify(g)), new CompressionStream('deflate-raw'));
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const isList = (x) => x === undefined || Array.isArray(x);

// Returns the guide, or null if the link isn't a guide this page can show.
export async function unpackGuide(packed, slug) {
  try {
    if (typeof packed !== 'string' || !packed || packed.length > MAX_PACKED || !/^[A-Za-z0-9_-]+$/.test(packed)) return null;
    const stream = new DecompressionStream('deflate-raw');
    const raw = new Blob([unb64url(packed)]).stream().pipeThrough(stream);
    const reader = raw.getReader();
    const parts = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_JSON) { reader.cancel(); return null; }
      parts.push(value);
    }
    const g = JSON.parse(new TextDecoder().decode(await new Blob(parts).arrayBuffer()));
    if (!g || typeof g !== 'object' || Array.isArray(g)) return null;
    if (typeof g.app !== 'string' || typeof g.slug !== 'string' || g.slug !== slug) return null;
    if (!g.summary || typeof g.summary !== 'object') return null;
    for (const k of ['steps', 'requirements', 'gotchas', 'blockers', 'sources', 'community', 'paths']) if (!isList(g[k])) return null;
    if (g.kind === 'curated') g.kind = 'live'; // a link can't claim to be a hand-checked library guide
    return g;
  } catch {
    return null;
  }
}

