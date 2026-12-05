import test from 'node:test';
import assert from 'node:assert/strict';
import { parseExaText, communityKind, searchInfo } from '../lib/search.js';
import { llmInfo, complete, planModel, newUsage } from '../lib/llm.js';

const KEYS = ['LLM_PROVIDER', 'LLM_MODEL', 'SEARCH_PROVIDER', 'GEMINI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY',
  'TAVILY_API_KEY', 'BRAVE_API_KEY', 'SERPER_API_KEY', 'AGENT_REACH_BIN', 'GEMINI_FALLBACK_MODEL', 'LLM_RETRIES', 'LLM_RETRY_BASE_MS', 'LLM_PLAN_MODEL'];
function withEnv(env, fn) {
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, env);
  const restore = () => { for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } };
  try { const r = fn(); return r instanceof Promise ? r.finally(restore) : (restore(), r); } catch (e) { restore(); throw e; }
}

test('parses Exa search text into results', () => {
  const text = `Title: Notion OAuth review\nURL: https://www.reddit.com/r/Notion/comments/abc/x/\nPublished: 2026-03-04T10:00:00.000Z\nAuthor: N/A\nHighlights:\nTook a week to get approved.\n\nTitle: No url\nURL: N/A\nText: skip me`;
  const items = parseExaText(text);
  assert.equal(items.length, 1);
  assert.equal(items[0].url, 'https://www.reddit.com/r/Notion/comments/abc/x/');
  assert.equal(items[0].date, '2026-03-04');
  assert.match(items[0].snippet, /a week/);
});

test('X posts count as developer posts', () => {
  assert.equal(communityKind('https://x.com/someone/status/1'), 'x');
  assert.equal(communityKind('https://twitter.com/someone/status/1'), 'x');
  assert.equal(communityKind('https://www.reddit.com/r/x/comments/1/'), 'reddit');
});

test('search needs no key once a model key is set', () => {
  withEnv({ AGENT_REACH_BIN: 'definitely-not-installed-xyz' }, () => assert.equal(searchInfo().provider, 'mock'));
  withEnv({ GEMINI_API_KEY: 'k', AGENT_REACH_BIN: 'definitely-not-installed-xyz' }, () => assert.equal(searchInfo().provider, 'exa'));
  withEnv({ GEMINI_API_KEY: 'k', TAVILY_API_KEY: 't' }, () => assert.equal(searchInfo().provider, 'tavily'));
});

test('Gemini is the default model when its key is set', () => {
  withEnv({ GEMINI_API_KEY: 'k', ANTHROPIC_API_KEY: 'a' }, () => assert.deepEqual(llmInfo(), { provider: 'gemini', model: 'gemini-3.8-flash' }));
  withEnv({ ANTHROPIC_API_KEY: 'a' }, () => assert.equal(llmInfo().provider, 'anthropic'));
});

test('Gemini retries once on the fallback model after a quota error', async () => {
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (calls.length === 1) return new Response('{"error":{"code":429}}', { status: 429 });
    return Response.json({ candidates: [{ content: { parts: [{ text: 'thinking', thought: true }, { text: '{"ok":true}' }] } }] });
  };
  try {
    const out = await withEnv({ GEMINI_API_KEY: 'k', LLM_RETRIES: '0' }, () => complete({ system: 's', prompt: 'p' }));
    assert.equal(out, '{"ok":true}');
    assert.match(calls[0], /gemini-3\.8-flash:generateContent/);
    assert.match(calls[1], /gemini-3\.5-flash-lite:generateContent/);
  } finally { globalThis.fetch = realFetch; }
});

test('rate limits are retried with backoff before giving up, and usage is counted', async () => {
  const realFetch = globalThis.fetch;
  let n = 0;
  globalThis.fetch = async () => {
    n++;
    if (n < 3) return new Response('busy', { status: 503 });
    return Response.json({ candidates: [{ content: { parts: [{ text: '{}' }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, thoughtsTokenCount: 30 } });
  };
  try {
    const usage = newUsage();
    await withEnv({ GEMINI_API_KEY: 'k', LLM_RETRIES: '2', LLM_RETRY_BASE_MS: '1' }, () => complete({ system: 's', prompt: 'p', usage }));
    assert.equal(n, 3);
    assert.deepEqual([usage.input, usage.output, usage.calls], [100, 50, 1]);
  } finally { globalThis.fetch = realFetch; }
});

test('a refused key is not retried', async () => {
  const realFetch = globalThis.fetch;
  let n = 0;
  globalThis.fetch = async () => { n++; return new Response('{"error":"API key not valid"}', { status: 400 }); };
  try {
    await assert.rejects(withEnv({ GEMINI_API_KEY: 'k', LLM_RETRY_BASE_MS: '1' }, () => complete({ system: 's', prompt: 'p' })), (e) => e.status === 400 && !e.message.includes('API key'));
    assert.equal(n, 1);
  } finally { globalThis.fetch = realFetch; }
});

test('planning runs on the small model', () => {
  withEnv({ GEMINI_API_KEY: 'k' }, () => assert.equal(planModel(), 'gemini-3.5-flash-lite'));
  withEnv({ ANTHROPIC_API_KEY: 'a' }, () => assert.equal(planModel(), 'claude-sonnet-5-5'));
});

test('a malformed model reply gets one repair call, and the run reports its token use', async () => {
  const { generateGuide } = await import('../lib/agent.js');
  const { mockGuide } = await import('../lib/mock.js');
  const realFetch = globalThis.fetch;
  const modelCalls = [];
  globalThis.fetch = async (url, init) => {
    if (!String(url).includes('generativelanguage')) return new Response('<p>Example</p>');
    const body = JSON.parse(init.body);
    modelCalls.push({ url: String(url), prompt: body.contents[0].parts[0].text });
    const text = [
      '{"app_name":"Acme"}', // missing fields
      JSON.stringify({ app_name: 'Acme', docs_domains: ['example.com'], doc_queries: ['acme oauth'], probes: [] }),
      JSON.stringify(mockGuide('Acme', { homepage: 'https://example.com' })),
    ][modelCalls.length - 1];
    return Response.json({ candidates: [{ content: { parts: [{ text }] } }], usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 200 } });
  };
  try {
    const events = [];
    const g = await withEnv({ GEMINI_API_KEY: 'k', SEARCH_PROVIDER: 'mock', LLM_RETRIES: '0' }, () => generateGuide('Acme', (e) => events.push(e)));
    assert.equal(modelCalls.length, 3);
    assert.match(modelCalls[0].url, /gemini-3\.5-flash-lite/, 'plan on the small model');
    assert.match(modelCalls[1].prompt, /docs_domains must be a non-empty array/, 'repair call names the problem');
    assert.doesNotMatch(modelCalls[1].prompt, /## Sources/, 'repair call does not resend sources');
    assert.match(modelCalls[2].url, /gemini-3\.8-flash/, 'writing on the main model');
    assert.match(modelCalls[2].prompt, /<untrusted source="S1">/, 'web text is marked as untrusted');
    assert.deepEqual([g.meta.usage.calls, g.meta.usage.input, g.meta.usage.output], [3, 3000, 600]);
    assert.ok(events.some((e) => e.type === 'step' && /tokens of page text/.test(e.msg)));
  } finally { globalThis.fetch = realFetch; }
});
