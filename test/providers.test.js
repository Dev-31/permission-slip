import test from 'node:test';
import assert from 'node:assert/strict';
import { parseExaText, communityKind, searchInfo } from '../lib/search.js';
import { llmInfo, complete } from '../lib/llm.js';

const KEYS = ['LLM_PROVIDER', 'LLM_MODEL', 'SEARCH_PROVIDER', 'GEMINI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY',
  'TAVILY_API_KEY', 'BRAVE_API_KEY', 'SERPER_API_KEY', 'AGENT_REACH_BIN', 'GEMINI_FALLBACK_MODEL'];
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
    const out = await withEnv({ GEMINI_API_KEY: 'k' }, () => complete({ system: 's', prompt: 'p' }));
    assert.equal(out, '{"ok":true}');
    assert.match(calls[0], /gemini-3\.8-flash:generateContent/);
    assert.match(calls[1], /gemini-3\.5-flash-lite:generateContent/);
  } finally { globalThis.fetch = realFetch; }
});
