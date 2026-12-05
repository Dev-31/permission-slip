// Pluggable LLM client. Pick a provider with LLM_PROVIDER; no SDKs, plain fetch.
//   gemini     -> GEMINI_API_KEY, LLM_MODEL (default gemini-3.8-flash). Default provider when its key is set.
//                 The cheap planning call uses LLM_PLAN_MODEL (default gemini-3.5-flash-lite), so a guide
//                 spends one call of the stronger model's small free-tier daily quota, not two.
//                 On a 429/503 that survives retries it falls back once to GEMINI_FALLBACK_MODEL
//                 (default gemini-3.5-flash-lite; "off" disables it).
//   anthropic  -> ANTHROPIC_API_KEY, LLM_MODEL (default claude-sonnet-5-5)
//   openai     -> OPENAI_API_KEY, OPENAI_BASE_URL (any OpenAI-compatible API: OpenAI, Groq, OpenRouter, Ollama...)
//   mock       -> no network; replays a canned guide so the UI and pipeline can be tested offline
//
// Every call reports token usage to an optional `usage` meter, so a run can show what it cost
// and stop before it overspends (see agent.js).

const DEFAULTS = {
  anthropic: 'claude-sonnet-5-5',
  openai: 'gpt-4.1-mini',
  gemini: 'gemini-3.8-flash',
};
const PLAN_DEFAULTS = { gemini: 'gemini-3.5-flash-lite' };

export function llmInfo() {
  const provider = (process.env.LLM_PROVIDER || autodetect()).toLowerCase();
  return { provider, model: process.env.LLM_MODEL || DEFAULTS[provider] || 'mock' };
}

// Model for the small, structured planning step.
export function planModel() {
  const { provider, model } = llmInfo();
  return process.env.LLM_PLAN_MODEL || PLAN_DEFAULTS[provider] || model;
}

function autodetect() {
  if (process.env.GEMINI_API_KEY) return 'gemini';
  if (process.env.ANTHROPIC_API_KEY) return 'anthropic';
  if (process.env.OPENAI_API_KEY) return 'openai';
  return 'mock';
}

// A usage meter: tokens in and out across every call in one run.
export function newUsage() {
  return { calls: 0, input: 0, output: 0, models: {} };
}
function record(usage, model, input = 0, output = 0) {
  if (!usage) return;
  usage.calls++;
  usage.input += input || 0;
  usage.output += output || 0;
  usage.models[model] = (usage.models[model] || 0) + 1;
}

// Rough token count for budgeting before a call (about 4 characters a token for English).
export const estimateTokens = (s) => Math.ceil(String(s || '').length / 4);

export async function complete({ system, prompt, maxTokens = 8000, mock, model: override, usage }) {
  const { provider, model: base } = llmInfo();
  const model = override || base;
  if (provider === 'mock') {
    if (typeof mock !== 'function') throw new Error('LLM_PROVIDER=mock has no canned answer for this call');
    const out = await mock();
    record(usage, 'mock', estimateTokens(system) + estimateTokens(prompt), estimateTokens(out));
    return out;
  }
  if (provider === 'anthropic') {
    const r = await withRetry(() => post('https://api.anthropic.com/v1/messages', {
      'x-api-key': need('ANTHROPIC_API_KEY'),
      'anthropic-version': '2023-06-01',
    }, { model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: prompt }] }));
    record(usage, model, r.usage?.input_tokens, r.usage?.output_tokens);
    return r.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  }
  if (provider === 'openai') {
    const baseUrl = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
    const r = await withRetry(() => post(`${baseUrl}/chat/completions`, { authorization: `Bearer ${need('OPENAI_API_KEY')}` }, {
      model, max_tokens: maxTokens,
      messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
    }));
    record(usage, model, r.usage?.prompt_tokens, r.usage?.completion_tokens);
    return r.choices[0].message.content;
  }
  if (provider === 'gemini') {
    const fallback = process.env.GEMINI_FALLBACK_MODEL ?? 'gemini-3.5-flash-lite';
    try {
      return await withRetry(() => gemini(model, system, prompt, maxTokens, usage));
    } catch (e) {
      if (!e.retryable || !fallback || fallback === 'off' || fallback === model) throw e;
      return withRetry(() => gemini(fallback, system, prompt, maxTokens, usage));
    }
  }
  throw new Error(`Unknown LLM_PROVIDER "${provider}"`);
}

async function gemini(model, system, prompt, maxTokens, usage) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const r = await post(url, { 'x-goog-api-key': need('GEMINI_API_KEY') }, {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    // Gemini 3.x thinks before answering and thinking tokens count against this cap, so leave headroom.
    generationConfig: { maxOutputTokens: Math.max(maxTokens * 2, 8000), responseMimeType: 'application/json' },
  });
  const m = r.usageMetadata || {};
  record(usage, model, m.promptTokenCount, (m.candidatesTokenCount || 0) + (m.thoughtsTokenCount || 0));
  const parts = r.candidates?.[0]?.content?.parts;
  if (!parts) throw new Error(`Gemini returned no text (${r.candidates?.[0]?.finishReason || r.promptFeedback?.blockReason || 'empty reply'})`);
  return parts.filter((p) => !p.thought && p.text).map((p) => p.text).join('');
}

// Retry rate limits, overloads and network errors with exponential backoff and jitter.
// LLM_RETRIES (default 2) extra tries; LLM_RETRY_BASE_MS (default 1500).
export async function withRetry(fn, { retries = Number(process.env.LLM_RETRIES ?? 2), baseMs = Number(process.env.LLM_RETRY_BASE_MS ?? 1500) } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (!e.retryable || attempt >= retries) throw e;
      const wait = e.retryAfterMs ?? baseMs * 2 ** attempt * (0.75 + Math.random() / 2);
      await new Promise((r) => setTimeout(r, Math.min(wait, 20_000)));
    }
  }
}

function need(name) {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

export class LlmError extends Error {
  constructor(status, detail) {
    super(`LLM call failed: HTTP ${status}`);
    this.status = status;
    this.detail = detail; // provider's own message: logged on the server, never sent to the browser
    this.retryable = status === 429 || status === 408 || status >= 500;
  }
}

async function post(url, headers, body) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    });
  } catch (e) {
    const err = new Error(`LLM call failed: ${e.name === 'TimeoutError' ? 'timed out' : 'network error'}`);
    err.retryable = true;
    throw err;
  }
  if (!res.ok) {
    const err = new LlmError(res.status, (await res.text()).slice(0, 500));
    const ra = Number(res.headers.get('retry-after'));
    if (ra > 0) err.retryAfterMs = ra * 1000;
    throw err;
  }
  return res.json();
}

// Pull the first JSON object out of a model reply (handles ```json fences and chatter).
export function parseJsonReply(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('Model reply had no JSON object');
  return JSON.parse(body.slice(start, end + 1));
}
