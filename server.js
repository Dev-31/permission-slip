// Permission Slip: OAuth app setup guides for developers building AI agents.
// Plain node:http, no framework. Routes:
//   GET /                     library + "ask the agent" box (single page app)
//   GET /g/:slug              a guide (same page, client-side routing; shareable link)
//   GET /api/guides           list of guides (curated + generated)
//   GET /api/guides/:slug     one guide as JSON
//   GET /api/guides/:slug.md  one guide as Markdown
//   GET /api/generate?app=…   runs the live agent, streams progress as Server-Sent Events
//   GET /api/health           provider info

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateGuide, slugify } from './lib/agent.js';
import { verifyGuide } from './lib/verify.js';
import { llmInfo } from './lib/llm.js';
import { searchInfo } from './lib/search.js';
import { toMarkdown } from './lib/markdown.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
loadDotEnv(path.join(ROOT, '.env'));
const GEN_DIR = process.env.DATA_DIR || path.join(ROOT, 'data', 'generated');
const MAX_LIVE_RUNS = Number(process.env.MAX_LIVE_RUNS || 2);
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
        out.set(g.slug, g.kind === 'curated' ? verifyGuide(g) : g);
      } catch (e) {
        console.warn(`Skipping ${f}: ${e.message}`);
      }
    }
  }
  return out;
}
let guides = loadGuides();

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const STATIC = {
  '/vendor/rough.js': path.join(ROOT, 'node_modules', 'roughjs', 'bundled', 'rough.js'),
};

let liveRuns = 0;

export const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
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
});

async function generate(url, req, res) {
  const app = (url.searchParams.get('app') || '').trim().slice(0, 120);
  if (!app) return json(res, { error: 'Type an app name or website.' }, 400);

  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  const emit = (e) => res.write(`data: ${JSON.stringify(e)}\n\n`);

  // Re-use a guide made in the last 7 days unless ?fresh=1.
  const existing = guides.get(slugify(app));
  if (existing && url.searchParams.get('fresh') !== '1') {
    const age = Date.now() - Date.parse(existing.generated_at || existing.checked_on || 0);
    if (existing.kind === 'curated' || age < 7 * 864e5) {
      emit({ type: 'done', slug: existing.slug, cached: true });
      return res.end();
    }
  }
  if (liveRuns >= MAX_LIVE_RUNS) {
    emit({ type: 'error', msg: 'The agent is busy with other apps right now. Try again in a minute.' });
    return res.end();
  }
  liveRuns++;
  const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
  try {
    const guide = await generateGuide(app, emit);
    fs.writeFileSync(path.join(GEN_DIR, `${guide.slug}.json`), JSON.stringify(guide, null, 2));
    guides.set(guide.slug, guide);
    emit({ type: 'done', slug: guide.slug });
  } catch (e) {
    console.error(e);
    emit({ type: 'error', msg: `The agent stopped: ${e.message}` });
  } finally {
    clearInterval(ping);
    liveRuns--;
    res.end();
  }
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
