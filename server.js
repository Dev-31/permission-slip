// Permission Slip: OAuth app setup guides for developers building AI agents.
// Plain node:http, no framework. Routes:
//   GET /                     library + "ask the agent" box (single page app)
//   GET /g/:slug              a guide (same page, client-side routing; shareable link)
//   GET /api/guides           list of guides (curated + generated)
//   GET /api/guides/:slug     one guide as JSON
//   GET /api/guides/:slug.md  one guide as Markdown
//   GET /api/generate?app=…   runs the live agent, streams progress as Server-Sent Events
//   POST /api/recheck         brings one guide up to date (only changed pages reach the model), SSE
//   GET /api/health           provider info

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateGuide, slugify } from './lib/agent.js';
import { recheckGuide } from './lib/recheck.js';
import { verifyGuide } from './lib/verify.js';
import { validateGuide } from './lib/validate.js';
import { llmInfo } from './lib/llm.js';
import { searchInfo } from './lib/search.js';
import { toMarkdown } from './lib/markdown.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
loadDotEnv(path.join(ROOT, '.env'));
// On Vercel only /tmp is writable, and it's per instance: live guides there are short-lived.
const GEN_DIR = process.env.DATA_DIR || (process.env.VERCEL ? '/tmp/permission-slip/generated' : path.join(ROOT, 'data', 'generated'));
if (process.env.VERCEL && !process.env.DATA_DIR) process.env.DATA_DIR = GEN_DIR;
const MAX_LIVE_RUNS = Number(process.env.MAX_LIVE_RUNS || 2);
// Live runs cost model tokens, so each client gets RUNS_PER_HOUR of them (default 5).
const RUNS_PER_HOUR = Number(process.env.RUNS_PER_HOUR || 5);
const runLog = new Map(); // client -> [timestamps]

// Same headers on every response. The page loads only its own scripts; fonts come from Google Fonts.
const SECURITY_HEADERS = {
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
};
fs.mkdirSync(GEN_DIR, { recursive: true });

// Curated guides were checked by hand against the official pages, so only the structural
// checks run on them (no page text is passed, so no number check).
function loadGuides() {
  const out = new Map();
  for (const dir of [path.join(ROOT, 'guides'), GEN_DIR]) {
    for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
      try {
        const g = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        if (!g.slug) continue;
        // A generated file can never replace a hand-checked library guide.
        if (dir === GEN_DIR && (g.kind === 'curated' || out.get(g.slug)?.kind === 'curated')) continue;
        out.set(g.slug, g.kind === 'curated' ? verifyGuide(g) : g);
      } catch (e) {
        console.warn(`Skipping ${f}: ${e.message}`);
      }
    }
  }
  return out;
}
let guides = loadGuides();

// A live run for an app that has a hand-checked library guide (a fresh research of "GitHub", or a
// name that slugs to the same thing) is kept beside it under its own slug, never over it.
export function keepOffCurated(guide, held = guides) {
  if (held.get(guide.slug)?.kind !== 'curated') return { ...guide, kind: 'live' };
  return { ...guide, kind: 'live', slug: `${guide.slug}-live`.slice(0, 60) };
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const STATIC = {
  '/vendor/rough.js': path.join(ROOT, 'node_modules', 'roughjs', 'bundled', 'rough.js'),
};

let liveRuns = 0;

export async function handle(req, res) {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    if (p === '/api/recheck' && req.method === 'POST') return recheck(req, res);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');

    if (p === '/api/health') return json(res, { ok: true, llm: llmInfo(), search: searchInfo() });

    if (p === '/api/guides') {
      const list = [...guides.values()].map(card).sort((a, b) => (a.kind === b.kind ? a.app.localeCompare(b.app) : a.kind === 'curated' ? -1 : 1));
      return json(res, { guides: list, llm: llmInfo(), search: searchInfo() });
    }

    const m = p.match(/^\/api\/guides\/([a-z0-9-]+)(\.md)?$/);
    if (m) {
      const g = guides.get(m[1]);
      if (!g) return json(res, { error: 'No guide with that name yet.' }, 404);
      if (m[2]) return send(res, 200, toMarkdown(g), 'text/markdown; charset=utf-8', { 'content-disposition': `attachment; filename="${g.slug}-oauth-guide.md"` });
      return json(res, g);
    }

    if (p === '/api/generate') return generate(url, req, res);

    if (STATIC[p]) return file(res, STATIC[p]);
    if (p !== '/' && p !== '/research' && !p.startsWith('/g/')) {
      const f = path.join(ROOT, 'public', path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
      if (f.startsWith(path.join(ROOT, 'public')) && fs.existsSync(f) && fs.statSync(f).isFile()) return file(res, f);
      return send(res, 404, 'Not found');
    }
    return file(res, path.join(ROOT, 'public', 'index.html'));
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, 'Something went wrong.');
  }
}

export const server = http.createServer(handle);

async function generate(url, req, res) {
  // An app name or a website: printable characters only, no control characters, short.
  const app = (url.searchParams.get('app') || '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!app) return json(res, { error: 'Type an app name or website.' }, 400);

  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  const emit = (e) => { if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(e)}\n\n`); };

  // Re-use a guide made in the last 7 days unless ?fresh=1.
  const existing = guides.get(slugify(app));
  if (existing && url.searchParams.get('fresh') !== '1') {
    const age = Date.now() - Date.parse(existing.generated_at || existing.checked_on || 0);
    if (existing.kind === 'curated' || age < 7 * 864e5) {
      // Send the guide itself: the page's next request may reach a server instance that never saw it.
      emit({ type: 'done', slug: existing.slug, cached: true, guide: existing });
      return res.end();
    }
  }
  if (!allowRun(req, emit)) return res.end();
  let closed = false;
  req.on('close', () => { closed = true; });
  const ping = setInterval(() => !closed && res.write(': ping\n\n'), 15_000);
  try {
    const guide = keepOffCurated(await generateGuide(app, emit));
    fs.writeFileSync(path.join(GEN_DIR, `${guide.slug}.json`), JSON.stringify(guide, null, 2));
    guides.set(guide.slug, guide);
    // The guide rides along with "done" so the page can show it even if the next request lands on
    // another server instance (serverless hosts don't share /tmp).
    emit({ type: 'done', slug: guide.slug, guide });
  } catch (e) {
    // Full detail (including any provider error body) stays in the server log.
    console.error(e, e.detail || '');
    emit({ type: 'error', msg: `The agent stopped: ${publicMessage(e)}` });
  } finally {
    clearInterval(ping);
    liveRuns--;
    res.end();
  }
}

// Live runs and rechecks share one limit: a few at a time overall, RUNS_PER_HOUR per client.
function allowRun(req, emit) {
  if (liveRuns >= MAX_LIVE_RUNS) {
    emit({ type: 'error', msg: 'The agent is busy with other apps right now. Try again in a minute.' });
    return false;
  }
  const who = clientId(req);
  const recent = (runLog.get(who) || []).filter((t) => Date.now() - t < 3600e3);
  if (recent.length >= RUNS_PER_HOUR) {
    emit({ type: 'error', msg: `You've run ${RUNS_PER_HOUR} live researches or rechecks in the last hour. Try again later, or open a guide from the library.` });
    return false;
  }
  runLog.set(who, [...recent, Date.now()]);
  if (runLog.size > 10_000) runLog.clear();
  liveRuns++;
  return true;
}

// The page sends the guide it is showing, because this server instance may not hold it (serverless
// instances don't share storage). A guide this server holds is used as is. A guide from the browser
// is only accepted in the guide shape, its result goes back to that browser alone, and it is never
// saved here, so nobody can plant a guide for other visitors.
// Use the server's copy unless the browser holds a newer one (an earlier recheck carries the page
// fingerprints that let the next one skip unchanged pages).
export function preferServerCopy(held, sent) {
  const stamp = (g) => Date.parse(g?.rechecked_at || g?.generated_at || 0) || 0;
  return Boolean(held) && (!sent || stamp(sent) <= stamp(held));
}

async function recheck(req, res) {
  let body;
  try {
    body = JSON.parse(await readBody(req, 512 * 1024));
  } catch (e) {
    return json(res, { error: e.message === 'too large' ? 'That guide is too large to recheck.' : 'Send the guide as JSON.' }, 400);
  }
  const slug = String(body?.slug || '').slice(0, 60);
  const held = guides.get(slug);
  const sent = body?.guide;
  const fromServer = preferServerCopy(held, sent);
  const prev = fromServer ? held : sent;
  if (!prev || validateGuide(prev).length || !Array.isArray(prev.sources)) return json(res, { error: 'Open the guide again, then recheck.' }, 400);

  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  const emit = (e) => { if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(e)}\n\n`); };
  if (!allowRun(req, emit)) return res.end();
  const ping = setInterval(() => !res.writableEnded && res.write(': ping\n\n'), 15_000);
  try {
    const guide = await recheckGuide({ ...prev, slug: slugify(prev.slug || prev.app || 'app'), kind: prev.kind === 'curated' ? 'curated' : 'live' }, emit);
    // Keep the update here only when it started from this server's own agent guide.
    if (fromServer && held.kind === 'live') {
      fs.writeFileSync(path.join(GEN_DIR, `${guide.slug}.json`), JSON.stringify(guide, null, 2));
      guides.set(guide.slug, guide);
    }
    emit({ type: 'done', slug: guide.slug, guide });
  } catch (e) {
    console.error(e, e.detail || '');
    emit({ type: 'error', msg: `The recheck stopped: ${publicMessage(e)}` });
  } finally {
    clearInterval(ping);
    liveRuns--;
    res.end();
  }
}

function readBody(req, max) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > max) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// Who is asking, for the per-client run limit. Behind a proxy, set TRUST_PROXY=1 to use X-Forwarded-For.
function clientId(req) {
  if (process.env.VERCEL) {
    const ip = String(req.headers['x-real-ip'] || req.headers['x-vercel-forwarded-for'] || '').split(',')[0].trim();
    if (ip) return ip;
  }
  if (process.env.TRUST_PROXY === '1') {
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (fwd) return fwd;
  }
  return req.socket.remoteAddress || 'unknown';
}

// Errors shown in the browser say what happened, never the provider's raw reply.
function publicMessage(e) {
  if (e.status === 429) return 'the AI model is rate-limited right now (free-tier quota). Try again later.';
  if (e.status === 401 || e.status === 403) return 'the AI model key was refused. Check the key in .env.';
  if (e.status) return `the AI model returned an error (HTTP ${e.status}).`;
  if (/is not set$/.test(e.message)) return 'no AI model key is set.';
  return String(e.message || 'unknown error').replace(/https?:\/\/\S+/g, '[link]').slice(0, 200);
}

function card(g) {
  const s = g.summary || {};
  return {
    slug: g.slug,
    app: g.app,
    category: g.category,
    kind: g.kind,
    demo: !!g.meta?.demo,
    checked_on: g.checked_on,
    difficulty: s.difficulty,
    difficulty_label: s.difficulty_label,
    one_liner: s.one_liner,
    time_to_production: s.time_to_production,
    approval: s.approval?.needed,
    community: (g.community || []).length,
    auth: g.auth,
    site_warning: g.site_warning || null,
  };
}

function json(res, body, status = 200) {
  send(res, status, JSON.stringify(body), 'application/json; charset=utf-8');
}
function send(res, status, body, type = 'text/plain; charset=utf-8', headers = {}) {
  res.writeHead(status, { 'content-type': type, ...headers });
  res.end(body);
}
function file(res, f) {
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
}

function loadDotEnv(f) {
  if (!fs.existsSync(f)) return;
  for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

export function reloadGuides() {
  guides = loadGuides();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3000);
  server.listen(port, () => {
    const { provider, model } = llmInfo();
    console.log(`Permission Slip on http://localhost:${port}  (LLM: ${provider}${provider === 'mock' ? ', demo mode' : ` ${model}`}; search: ${searchInfo().provider})`);
  });
}
