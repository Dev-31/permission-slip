// The live research agent. A fixed pipeline of small agent steps, each streamed to the UI:
//   plan -> official docs -> probe (try the real endpoints) -> developer chatter -> write -> verify
// The pipeline is fixed on purpose: every run does the same checks in the same order, the
// model only does the judgment parts (planning queries, reading pages, writing), and code
// grades the evidence afterwards (see verify.js).

import { complete, parseJsonReply, llmInfo } from './llm.js';
import { webSearch, socialSearch, fetchText, communityKind, safeHost, searchInfo } from './search.js';
import { verifyGuide, normalize } from './verify.js';
import { GUIDE_SCHEMA, COMPOSIO_FACTS, COMPOSIO_SOURCE } from './schema.js';
import { mockPlan, mockGuide, mockSearch } from './mock.js';

const today = () => new Date().toISOString().slice(0, 10);

export async function generateGuide(input, emit = () => {}) {
  const started = Date.now();
  const pageText = {};
  const allowed = new Set([normalize(COMPOSIO_SOURCE.url)]);
  const fetched = [];
  const log = (stage, msg, extra = {}) => emit({ type: 'step', stage, msg, ...extra });

  log('plan', `Working out who "${input}" is and where its developer docs live…`);
  const plan = parseJsonReply(await complete({
    system: 'You plan research on OAuth app registration for a given app. Reply with JSON only.',
    prompt: planPrompt(input),
    maxTokens: 1500,
    mock: () => JSON.stringify(mockPlan(input)),
  }));
  log('plan', `It's ${plan.app_name}. Looking in ${plan.docs_domains?.join(', ') || 'its docs'}.`, { done: true });

  // 1. Official docs: search, prefer the provider's own domains, open the best pages.
  log('docs', 'Searching the official docs…');
  const officialHits = [];
  for (const q of (plan.doc_queries || []).slice(0, 4)) {
    for (const hit of await safeSearch(q, 5)) {
      allowed.add(normalize(hit.url));
      if (isOfficial(hit.url, plan) && !officialHits.some((h) => normalize(h.url) === normalize(hit.url))) officialHits.push(hit);
    }
  }
  for (const hit of officialHits.slice(0, 6)) {
    const page = await fetchText(hit.url);
    if (page.ok && page.text.length > 400) {
      pageText[hit.url] = page.text;
      fetched.push({ title: hit.title, url: hit.url });
      log('docs', `Read ${hit.title}`, { url: hit.url });
    } else {
      log('docs', `Couldn't open ${safeHost(hit.url)} (${page.status || page.error || 'empty'}), using the search snippet only`, { warn: true });
      pageText[hit.url] = hit.snippet || '';
      fetched.push({ title: hit.title, url: hit.url, snippetOnly: true });
    }
  }
  log('docs', `${fetched.length} official pages collected.`, { done: true });

  // 2. Probe: hit the endpoints the plan names. Proves they exist without any credentials.
  log('probe', 'Trying the real endpoints (no credentials, nothing created)…');
  const tested = [];
  for (const p of plan.probes || []) {
    const r = await probe(p.url);
    tested.push({ what: p.what, url: p.url, result: r });
    log('probe', `${p.what}: ${r}`, { url: p.url });
  }
  log('probe', `${tested.length} checks run.`, { done: true });

  // 3. What developers say: Reddit, Stack Overflow, GitHub issues, Hacker News, vendor forums.
  log('community', 'Looking for what developers say (Reddit, Stack Overflow, GitHub, HN, forums)…');
  const name = plan.app_name;
  const communityQueries = [
    `site:reddit.com ${name} OAuth app approval OR verification OR review`,
    `site:stackoverflow.com ${name} OAuth`,
    `site:github.com ${name} OAuth app approval issue`,
    `site:news.ycombinator.com ${name} OAuth`,
    `${name} OAuth app review how long forum`,
  ];
  const posts = [];
  for (const q of communityQueries) {
    for (const hit of await safeSearch(q, 5)) {
      const kind = communityKind(hit.url);
      if (!kind || posts.some((x) => normalize(x.url) === normalize(hit.url))) continue;
      allowed.add(normalize(hit.url));
      posts.push({ ...hit, kind });
    }
  }
  // Agent Reach's own social channels (Reddit public search; X only if the operator opted in).
  for (const hit of await socialSearch(`${name} OAuth app`, { max: 5 })) {
    const kind = communityKind(hit.url);
    if (!kind || posts.some((x) => normalize(x.url) === normalize(hit.url))) continue;
    allowed.add(normalize(hit.url));
    posts.push({ ...hit, kind });
  }
  log('community', `${posts.length} developer posts found.`, { done: true });

  // 4. Write the guide from what was gathered.
  log('write', 'Writing the guide from what I found…');
  const sources = [
    { id: 'S0', ...COMPOSIO_SOURCE, kind: 'composio' },
    ...fetched.map((f, i) => ({ id: `S${i + 1}`, title: f.title, url: f.url, kind: 'official', snippetOnly: !!f.snippetOnly })),
  ];
  pageText[COMPOSIO_SOURCE.url] = COMPOSIO_FACTS;
  const raw = parseJsonReply(await complete({
    system: WRITER_SYSTEM,
    prompt: writePrompt({ input, plan, sources, pageText, tested, posts }),
    maxTokens: 9000,
    mock: () => JSON.stringify(mockGuide(input, plan)),
  }));
  log('write', 'Draft written.', { done: true });

  // 5. Verify in code.
  log('verify', 'Checking every claim against the pages it cites…');
  const guide = verifyGuide(
    {
      ...raw,
      slug: slugify(plan.app_name),
      app: plan.app_name,
      kind: 'live',
      generated_at: new Date().toISOString(),
      checked_on: today(),
      sources: sources.map((s) => ({ ...s, accessed: today() })),
      evidence: { ...(raw.evidence || {}), tested },
      meta: { llm: llmInfo(), search: searchInfo(), seconds: Math.round((Date.now() - started) / 1000), demo: llmInfo().provider === 'mock' },
    },
    { pageText, allowedUrls: allowed },
  );
  const flagged = guide.evidence.unverified.length;
  log('verify', flagged ? `${flagged} claim${flagged > 1 ? 's' : ''} marked unverified or to check.` : 'Every claim has a source.', { done: true });
  return guide;
}

async function safeSearch(q, max) {
  try {
    return await webSearch(q, { max, mock: mockSearch });
  } catch {
    return [];
  }
}

function isOfficial(url, plan) {
  const h = safeHost(url);
  if (!h) return false;
  return (plan.docs_domains || []).some((d) => h === d || h.endsWith(`.${d}`));
}

// GET the endpoint and describe what came back. A 400/401 on an authorize URL without a
// client_id still proves the endpoint is live.
async function probe(url) {
  if (!/^https:\/\//.test(url || '')) return 'skipped (not an https URL)';
  try {
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(12_000) });
    if (url.includes('.well-known/openid-configuration') && res.ok) {
      const j = await res.json().catch(() => null);
      if (j?.authorization_endpoint) return `live, OIDC discovery lists ${j.authorization_endpoint}`;
    }
    if (res.status >= 300 && res.status < 400) return `live (HTTP ${res.status}, redirects to ${safeHost(res.headers.get('location') || '') || 'sign-in'})`;
    if (res.status === 404) return 'not found (HTTP 404), endpoint may differ';
    return `live (HTTP ${res.status})`;
  } catch (e) {
    return `no answer (${e.name === 'TimeoutError' ? 'timed out' : 'network error'})`;
  }
}

export function slugify(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'app';
}

function planPrompt(input) {
  return `A developer typed: "${input}". They want to register an OAuth app with this provider so their AI agent's users can connect it.

Return JSON:
{
  "app_name": "official product name",
  "homepage": "https://...",
  "docs_domains": ["domains that host the provider's OWN developer docs, e.g. developers.example.com, example.com"],
  "doc_queries": ["3-4 web searches that find: how to create/register an OAuth app; app review / verification / marketplace approval; scopes and token lifetime"],
  "probes": [{"what": "short label", "url": "https://... public endpoint to GET without credentials: the OAuth authorize URL, the token URL, the OIDC discovery document if any, the developer console"}]
}
Only list URLs you are confident exist. If the input is ambiguous, pick the most likely developer-facing product.`;
}

const WRITER_SYSTEM = `You write OAuth app setup guides for developers building AI agents. The reader wants to know:
how hard it is, how long it takes (including any approval wait), what can block them, what an agent can do for them, and where they must take over.
Rules:
- Use ONLY the numbered sources and community posts given. Cite source ids on every step, requirement and gotcha.
- If something matters but no source supports it, still include it but give it "sources": [] so it shows as unverified. Never invent URLs.
- Prefer exact numbers from the sources (days, user caps, token lifetimes). Do not round or guess numbers.
- Approval wait: base it on official statements first, then community reports. Say which and give confidence high/medium/low.
- "who" is "agent" only for steps an agent can do with no human login, payment, legal agreement or identity check (e.g. drafting a privacy policy, generating the redirect URI list, writing the scope justification, checking the endpoint). Console clicks behind a login, legal agreements, domain verification and submitting for review are "you".
- Write plainly and briefly. Reply with JSON only.`;

function writePrompt({ input, plan, sources, pageText, tested, posts }) {
  const src = sources.map((s) => `[${s.id}] ${s.title} — ${s.url}${s.snippetOnly ? ' (snippet only)' : ''}\n${(pageText[s.url] || '').slice(0, 7000)}`).join('\n\n---\n\n');
  const comm = posts.slice(0, 15).map((p, i) => `[C${i + 1}] (${p.kind}) ${p.title} — ${p.url}${p.date ? ` — ${p.date}` : ''}\n${(p.snippet || '').slice(0, 400)}`).join('\n\n');
  const probes = tested.map((t) => `- ${t.what} (${t.url}): ${t.result}`).join('\n');
  return `App the developer asked about: "${input}" (resolved as ${plan.app_name}, ${plan.homepage}).

## Sources
${src}

## Endpoint checks the agent ran
${probes || '(none)'}

## Developer posts
${comm || '(none found)'}

Write the guide as JSON matching this shape:
${GUIDE_SCHEMA}`;
}
