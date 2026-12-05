// Shape checks for what the model returns. A reply that parses as JSON but is missing the parts
// the UI and verifier depend on is caught here, and the agent asks the model once to repair it.

const isStr = (x) => typeof x === 'string' && x.trim().length > 0;
const isArr = Array.isArray;

export function validatePlan(p) {
  const errors = [];
  if (!p || typeof p !== 'object') return ['reply is not a JSON object'];
  if (!isStr(p.app_name)) errors.push('app_name must be a non-empty string');
  if (!isArr(p.docs_domains) || !p.docs_domains.length) errors.push('docs_domains must be a non-empty array of domains');
  else if (p.docs_domains.some((d) => !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(String(d)))) errors.push('docs_domains must be bare domains like developers.example.com');
  if (!isArr(p.doc_queries) || !p.doc_queries.length) errors.push('doc_queries must be a non-empty array of strings');
  if (p.probes && !isArr(p.probes)) errors.push('probes must be an array');
  return errors;
}

// Words that don't name a product, so dropping them from app_name is fine.
const FILLER = new Set(['api', 'apis', 'app', 'apps', 'the', 'and', 'for', 'oauth', 'sdk', 'inc', 'llc', 'ltd', 'developer', 'developers', 'platform', 'integration']);

// The planner sometimes widens a product to its parent company ("Meta Muse" -> "Meta"), and then
// researches the wrong product. If app_name drops a word the developer typed, ask it to keep it.
// Soft check: it triggers one repair call, but never fails the run on its own.
export function planNameErrors(p, input) {
  const typed = String(input || '').trim();
  if (!typed || /[./:]/.test(typed) || !p || typeof p.app_name !== 'string') return [];
  const name = p.app_name.toLowerCase();
  const dropped = typed.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !FILLER.has(w) && !name.includes(w));
  if (!dropped.length) return [];
  return [`app_name "${p.app_name}" drops "${dropped.join('", "')}" from what the developer typed (${JSON.stringify(typed)}). Name the specific product they typed, not only the parent company, and aim docs_domains, doc_queries and probes at that product.`];
}

// Keep only well-formed plan fields; drop anything else the model added.
export function cleanPlan(p) {
  return {
    app_name: String(p.app_name).trim().slice(0, 80),
    homepage: /^https:\/\//.test(p.homepage || '') ? p.homepage : '',
    docs_domains: p.docs_domains.map((d) => String(d).toLowerCase().trim()).slice(0, 6),
    doc_queries: p.doc_queries.filter(isStr).map((q) => q.slice(0, 200)).slice(0, 4),
    auth: ['oauth', 'api_key', 'none', 'unknown'].includes(p.auth) ? p.auth : 'unknown',
    probes: (p.probes || []).filter((x) => x && isStr(x.url) && /^https:\/\//.test(x.url)).map((x) => ({ what: String(x.what || 'endpoint').slice(0, 80), url: x.url.slice(0, 500) })).slice(0, 4),
  };
}

export function validateGuide(g) {
  const errors = [];
  if (!g || typeof g !== 'object') return ['reply is not a JSON object'];
  const s = g.summary;
  if (!s || typeof s !== 'object') errors.push('summary object is missing');
  else {
    if (!isStr(s.one_liner)) errors.push('summary.one_liner is missing');
    const d = Number(s.difficulty);
    if (!(d >= 1 && d <= 5)) errors.push('summary.difficulty must be a number from 1 to 5');
    if (!isStr(s.start_here)) errors.push('summary.start_here is missing');
    if (!s.approval || !['yes', 'no', 'depends'].includes(s.approval.needed)) errors.push('summary.approval.needed must be yes, no or depends');
  }
  if (!isArr(g.steps) || !g.steps.length) errors.push('steps must be a non-empty array');
  else g.steps.forEach((st, i) => {
    if (!isStr(st?.title)) errors.push(`steps[${i}].title is missing`);
    if (!['agent', 'you', 'both'].includes(st?.who)) errors.push(`steps[${i}].who must be agent, you or both`);
    if (st && st.sources !== undefined && !isArr(st.sources)) errors.push(`steps[${i}].sources must be an array`);
  });
  for (const k of ['requirements', 'gotchas', 'blockers', 'community', 'paths']) {
    if (g[k] !== undefined && !isArr(g[k])) errors.push(`${k} must be an array`);
  }
  return errors;
}
