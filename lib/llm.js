// Pluggable LLM client. Pick a provider with LLM_PROVIDER; no SDKs, plain fetch.
//   anthropic  -> ANTHROPIC_API_KEY, LLM_MODEL (default claude-sonnet-5-5)
//   openai     -> OPENAI_API_KEY, OPENAI_BASE_URL (any OpenAI-compatible API: OpenAI, Groq, OpenRouter, Ollama...)
//   gemini     -> GEMINI_API_KEY, LLM_MODEL (default gemini-2.5-flash)
//   mock       -> no network; replays a canned guide so the UI and pipeline can be tested offline

const DEFAULTS = {
  anthropic: 'claude-sonnet-5-5',
  openai: 'gpt-4.1-mini',
  gemini: 'gemini-2.5-flash',
};

export function llmInfo() {
  const provider = (process.env.LLM_PROVIDER || autodetect()).toLowerCase();
  return { provider, model: process.env.LLM_MODEL || DEFAULTS[provider] || 'mock' };
}

function autodetect() {
  if (process.env.ANTHROPIC_API_KEY) return 'anthropic';
  if (process.env.OPENAI_API_KEY) return 'openai';
  if (process.env.GEMINI_API_KEY) return 'gemini';
  return 'mock';
}

export async function complete({ system, prompt, maxTokens = 8000, mock }) {
  const { provider, model } = llmInfo();
  if (provider === 'mock') {
    if (typeof mock === 'function') return mock();
    throw new Error('LLM_PROVIDER=mock has no canned answer for this call');
  }
  if (provider === 'anthropic') {
    const r = await post('https://api.anthropic.com/v1/messages', {
      'x-api-key': need('ANTHROPIC_API_KEY'),
      'anthropic-version': '2023-06-01',
    }, { model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: prompt }] });
    return r.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  }
  if (provider === 'openai') {
    const base = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
    const r = await post(`${base}/chat/completions`, { authorization: `Bearer ${need('OPENAI_API_KEY')}` }, {
      model, max_tokens: maxTokens,
      messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
    });
    return r.choices[0].message.content;
  }
  if (provider === 'gemini') {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const r = await post(url, { 'x-goog-api-key': need('GEMINI_API_KEY') }, {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { maxOutputTokens: maxTokens, responseMimeType: 'application/json' },
    });
    return r.candidates[0].content.parts.map((p) => p.text).join('');
  }
  throw new Error(`Unknown LLM_PROVIDER "${provider}"`);
}

function need(name) {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

async function post(url, headers, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`LLM call failed: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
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
