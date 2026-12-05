// Pluggable web search. Pick with SEARCH_PROVIDER (auto-detected from keys):
//   tavily -> TAVILY_API_KEY   brave -> BRAVE_API_KEY   serper -> SERPER_API_KEY   mock -> offline
// Every provider returns [{ title, url, snippet, date? }].
// We search Reddit through these engines (site:reddit.com) instead of Reddit's own API:
// Reddit closed unauthenticated .json in 2026 and stopped taking new Data API requests on Oct 31, 2026.

export function searchInfo() {
  return { provider: (process.env.SEARCH_PROVIDER || autodetect()).toLowerCase() };
}

function autodetect() {
  if (process.env.TAVILY_API_KEY) return 'tavily';
  if (process.env.BRAVE_API_KEY) return 'brave';
  if (process.env.SERPER_API_KEY) return 'serper';
  return 'mock';
}

export async function webSearch(query, { max = 6, mock } = {}) {
  const { provider } = searchInfo();
  if (provider === 'mock') return typeof mock === 'function' ? mock(query) : [];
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

async function getJson(url, init) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`Search failed: HTTP ${res.status}`);
  return res.json();
}

function stripTags(s = '') {
  return s.replace(/<[^>]+>/g, '');
}

// Fetch a page and reduce it to readable text for the model. Returns null on failure (we log it as a gap).
export async function fetchText(url, { maxChars = 12000 } = {}) {
  try {
    const res = await fetch(url, {
      headers: { 'user-agent': 'PermissionSlipBot/0.1 (OAuth setup guide research)' },
      redirect: 'follow',
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return { ok: false, status: res.status };
    const html = await res.text();
    return { ok: true, status: res.status, text: htmlToText(html).slice(0, maxChars) };
  } catch (e) {
    return { ok: false, status: 0, error: e.message };
  }
}

export function htmlToText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<(nav|footer|header)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|br)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

// Which community a URL belongs to, for the "What developers say" section.
export function communityKind(url) {
  const h = safeHost(url);
  if (!h) return null;
  if (h.endsWith('reddit.com')) return 'reddit';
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
