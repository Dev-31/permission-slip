// Pluggable web search. Pick with SEARCH_PROVIDER (auto-detected):
//   agent-reach -> the Agent Reach CLI (github.com/Panniantong/Agent-Reach, MIT) if it's installed:
//                  no key; also unlocks Reddit search and, opt-in, X search (see socialSearch)
//   exa         -> Exa's free hosted search, the same keyless backend Agent Reach's web search uses,
//                  called straight from Node so nothing else needs installing
//   tavily -> TAVILY_API_KEY   brave -> BRAVE_API_KEY   serper -> SERPER_API_KEY   mock -> offline
// Every provider returns [{ title, url, snippet, date? }].
// We search Reddit through search engines (site:reddit.com) instead of Reddit's own API:
// Reddit closed unauthenticated .json in 2026 and stopped taking new Data API requests on Oct 31, 2026.

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { safeFetch, readCapped, assertPublicUrl } from './netguard.js';
import { cached } from './cache.js';

const EXA_MCP = 'https://mcp.exa.ai/mcp';
const JINA = 'https://r.jina.ai/';

export function searchInfo() {
  return { provider: (process.env.SEARCH_PROVIDER || autodetect()).toLowerCase() };
}

function autodetect() {
  if (process.env.TAVILY_API_KEY) return 'tavily';
  if (process.env.BRAVE_API_KEY) return 'brave';
  if (process.env.SERPER_API_KEY) return 'serper';
  // With no LLM key the app is in demo mode, so real searches would be wasted.
  const llm = process.env.LLM_PROVIDER || (process.env.ANTHROPIC_API_KEY || process.env.OPENAI_API_KEY || process.env.GEMINI_API_KEY ? 'set' : 'mock');
  if (llm === 'mock') return 'mock';
  return agentReachBin() ? 'agent-reach' : 'exa';
}

// Path to the agent-reach CLI, or null if it isn't installed.
export function agentReachBin() {
  const bin = process.env.AGENT_REACH_BIN || 'agent-reach';
  if (bin.includes('/')) return existsSync(bin) ? bin : null;
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (dir && existsSync(path.join(dir, bin))) return path.join(dir, bin);
  }
  return null;
}

export async function webSearch(query, { max = 6, mock } = {}) {
  const { provider } = searchInfo();
  if (provider === 'mock') return typeof mock === 'function' ? mock(query) : [];
  // Same query within the cache window costs nothing (and spares the free search quota).
  return cached('search', `${provider}|${max}|${query}`, () => searchUncached(provider, query, max), { keep: (r) => r.length > 0 });
}

async function searchUncached(provider, query, max) {
  if (provider === 'agent-reach') return reachItems(await agentReach(['web', 'search', '--limit', String(max), '--', query]));
  if (provider === 'exa') return exaSearch(query, max);
  if (provider === 'tavily') {
    const r = await getJson('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.TAVILY_API_KEY}` },
      body: JSON.stringify({ query, max_results: max, search_depth: 'basic' }),
    });
    return (r.results || []).map((x) => ({ title: x.title, url: x.url, snippet: x.content, date: x.published_date }));
  }
  if (provider === 'brave') {
    const u = `https://api.search.brave.com/res/v1/web/search?count=${max}&q=${encodeURIComponent(query)}`;
    const r = await getJson(u, { headers: { 'x-subscription-token': process.env.BRAVE_API_KEY, accept: 'application/json' } });
    return (r.web?.results || []).map((x) => ({ title: x.title, url: x.url, snippet: stripTags(x.description), date: x.page_age || x.age }));
  }
  if (provider === 'serper') {
    const r = await getJson('https://google.serper.dev/search', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.SERPER_API_KEY },
      body: JSON.stringify({ q: query, num: max }),
    });
    return (r.organic || []).map((x) => ({ title: x.title, url: x.link, snippet: x.snippet, date: x.date }));
  }
  throw new Error(`Unknown SEARCH_PROVIDER "${provider}"`);
}

// Developer chatter from platforms a plain web search can't reach well. Only with the Agent Reach
// CLI: Reddit through its public-web route (no login), and X only when the operator opts in with
// AGENT_REACH_SOCIAL=reddit,x, because Agent Reach then uses the X login on that machine.
export async function socialSearch(query, { max = 5 } = {}) {
  if (searchInfo().provider !== 'agent-reach') return [];
  const want = (process.env.AGENT_REACH_SOCIAL || 'reddit').split(',').map((x) => x.trim().toLowerCase());
  const out = [];
  if (want.includes('reddit')) {
    try {
      out.push(...reachItems(await agentReach(['reddit', 'search', '--backend', 'public-web', '--limit', String(max), '--', query])));
    } catch { /* channel unavailable: the site:reddit.com web search still runs */ }
  }
  if (want.includes('x') || want.includes('twitter')) {
    try {
      out.push(...reachItems(await agentReach(['twitter', 'search', '--limit', String(max), '--', query])));
    } catch { /* not logged in or blocked */ }
  }
  return out;
}

// Run one Agent Reach command. It prints one JSON object: { ok, items, error }.
function agentReach(args, timeoutMs = 60_000) {
  const bin = agentReachBin();
  if (!bin) return Promise.reject(new Error('agent-reach is not installed'));
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      let out;
      try {
        out = JSON.parse(String(stdout).trim().split('\n').filter(Boolean).pop() || '{}');
      } catch {
        return reject(new Error(`agent-reach gave no JSON${err ? ` (${err.message})` : ''}`));
      }
      if (!out.ok) return reject(new Error(`agent-reach: ${out.error?.code || 'failed'} ${out.error?.message || ''}`.trim()));
      resolve(out.items || []);
    });
  });
}

function reachItems(items) {
  return items.filter((x) => x.url).map((x) => ({ title: x.title || x.url, url: x.url, snippet: (x.text || '').slice(0, 600), date: x.published_at || undefined }));
}

// Exa's free hosted MCP endpoint: JSON-RPC tools/call, answers as JSON or one SSE "data:" line.
async function exaCall(tool, args) {
  const res = await fetch(EXA_MCP, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(res.status === 429 ? 'Exa free search is rate-limited, try again shortly' : `Exa search failed: HTTP ${res.status}`);
  const raw = await res.text();
  const lines = raw.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim());
  const msg = JSON.parse(lines.length ? lines[lines.length - 1] : raw);
  if (msg.error) throw new Error(`Exa search failed: ${msg.error.message || msg.error.code}`);
  const text = (msg.result?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  if (msg.result?.isError) throw new Error(`Exa search failed: ${text.slice(0, 200)}`);
  return text;
}

async function exaSearch(query, max) {
  return parseExaText(await exaCall('web_search_exa', { query, numResults: max }));
}

// Exa answers with "Title: / URL: / Published: / Author:" blocks followed by text.
export function parseExaText(text) {
  const items = [];
  for (const block of ('\n' + String(text).trim()).split(/\n(?=Title: )/)) {
    const b = block.trim();
    if (!b.startsWith('Title:')) continue;
    const fields = {};
    const body = [];
    let header = true;
    for (const line of b.split('\n')) {
      const m = header && line.match(/^(Title|URL|Published|Author):\s*(.*)$/);
      if (m) fields[m[1].toLowerCase()] = m[2].trim();
      else {
        header = false;
        if (!/^(Highlights|Text):\s*$/.test(line.trim())) body.push(line);
      }
    }
    const na = (v) => (!v || v === 'N/A' ? undefined : v);
    if (na(fields.url)) items.push({ title: na(fields.title) || fields.url, url: fields.url, snippet: body.join('\n').trim().slice(0, 600), date: na(fields.published)?.slice(0, 10) });
  }
  return items;
}

async function getJson(url, init) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`Search failed: HTTP ${res.status}`);
  return res.json();
}

function stripTags(s = '') {
  return s.replace(/<[^>]+>/g, '');
}

// Fetch a page and reduce it to readable text for the model. Many docs sites render with JavaScript
// or block bots, so when a direct fetch fails or comes back nearly empty we fall back to a reader
// (Agent Reach's `web read` when installed, else Jina Reader), the same order Agent Reach uses.
export async function fetchText(url, { maxChars = 12000 } = {}) {
  if (searchInfo().provider === 'mock') return fetchUncached(url, maxChars);
  return cached('page', url, () => fetchUncached(url, maxChars), { keep: (r) => r.ok });
}

// Bypasses the page cache: a recheck has to see the page as it is now.
export function fetchFresh(url, { maxChars = 12000 } = {}) {
  return fetchUncached(url, maxChars);
}

async function fetchUncached(url, maxChars) {
  // Never hand a private or internal address to the readers either.
  try {
    await assertPublicUrl(url);
  } catch (e) {
    return { ok: false, status: 0, error: `blocked: ${e.message}` };
  }
  const direct = await fetchDirect(url, maxChars);
  if (direct.ok && direct.text.length >= 600) return direct;
  const provider = searchInfo().provider;
  if (provider === 'mock' || process.env.READER === 'off') return direct;
  try {
    let text;
    if (provider === 'agent-reach') {
      text = (await agentReach(['web', 'read', '--', url])).map((x) => x.text || '').join('\n');
    } else {
      const res = await fetch(JINA + url, { headers: { accept: 'text/plain' }, signal: AbortSignal.timeout(30_000) });
      if (!res.ok) return direct;
      text = await readCapped(res);
    }
    if (text && text.length > (direct.text?.length || 0)) return { ok: true, status: 200, text: text.slice(0, maxChars), via: provider === 'agent-reach' ? 'agent-reach' : 'jina' };
  } catch { /* keep the direct result */ }
  return direct;
}

async function fetchDirect(url, maxChars) {
  try {
    const res = await safeFetch(url, { headers: { 'user-agent': 'PermissionSlipBot/0.1 (OAuth setup guide research)' } });
    if (!res.ok) return { ok: false, status: res.status };
    const html = await readCapped(res);
    return { ok: true, status: res.status, text: htmlToText(html).slice(0, maxChars) };
  } catch (e) {
    return { ok: false, status: 0, error: e.message };
  }
}

// HTML to plain text in one pass. Pages come from the open web (and recheck URLs from whoever calls
// it), so this must stay linear: chained regexes like /<[^>]+>/ rescan the rest of the page from
// every '<' and a page of unclosed tags could stall the server for minutes.
const SKIP = new Set(['script', 'style', 'nav', 'footer', 'header', 'noscript', 'svg', 'template']);
const BREAK = new Set(['p', 'div', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'tr', 'br', 'section', 'article', 'pre', 'blockquote', 'dd', 'dt']);
const ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };

export function htmlToText(html) {
  const src = String(html || '');
  const lower = src.toLowerCase();
  const out = [];
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt === -1) { out.push(src.slice(i)); break; }
    out.push(src.slice(i, lt));
    if (lower.startsWith('<!--', lt)) {
      const close = src.indexOf('-->', lt + 4);
      if (close === -1) break;
      i = close + 3;
      continue;
    }
    if (!/[a-z/!?]/.test(lower[lt + 1] || '')) { out.push('<'); i = lt + 1; continue; } // a bare '<' is text
    const gt = src.indexOf('>', lt + 1);
    if (gt === -1) { out.push(src.slice(lt)); break; } // no tag closes anywhere after this point
    const m = /^<\s*(\/?)\s*([a-z][a-z0-9-]*)/.exec(lower.slice(lt, Math.min(gt + 1, lt + 40)));
    const name = m ? m[2] : '';
    const closing = Boolean(m && m[1]);
    i = gt + 1;
    if (!closing && SKIP.has(name) && src[gt - 1] !== '/') {
      const end = lower.indexOf(`</${name}`, i);
      if (end === -1) break; // unclosed script or menu: drop the rest, as the old regex chain did not
      const endGt = src.indexOf('>', end);
      i = endGt === -1 ? src.length : endGt + 1;
      out.push(' ');
      continue;
    }
    out.push(BREAK.has(name) && (closing || name === 'br') ? '\n' : ' ');
  }
  return out.join('')
    .replace(/&(nbsp|amp|lt|gt|quot|apos|#39);/g, (_, e) => ENTITIES[e])
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n[\n ]*/g, '\n')
    .trim();
}

// Which community a URL belongs to, for the "What developers say" section.
export function communityKind(url) {
  const h = safeHost(url);
  if (!h) return null;
  if (h.endsWith('reddit.com')) return 'reddit';
  if (h === 'x.com' || h.endsWith('.x.com') || h.endsWith('twitter.com')) return 'x';
  if (h.endsWith('stackoverflow.com') || h.endsWith('stackexchange.com')) return 'stackoverflow';
  if (h === 'news.ycombinator.com') return 'hackernews';
  if (h === 'github.com' && /\/(issues|discussions)\//.test(url)) return 'github';
  if (/^(discuss|community|forum|forums)\./.test(h) || h.includes('community.') || h.startsWith('groups.google.')) return 'forum';
  return null;
}

export function safeHost(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}
