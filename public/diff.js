// What changed between two versions of a guide. Runs in the browser (the Recheck button) and in
// tests. The model rewords things on every run, so items are matched by meaning (shared words),
// and a matched item only counts as changed when a fact moved: a number, the evidence label, a
// severity, or most of the wording.

const SUMMARY = [
  ['difficulty_label', 'Difficulty'],
  ['time_to_first_test', 'First test call'],
  ['time_to_production', 'Ready for real users'],
  ['approval.needed', 'Provider review needed'],
  ['approval.wait', 'Review wait'],
  ['approval.confidence', 'Confidence'],
];
const LISTS = [
  ['steps', 'Step', (x) => x.title, (x) => `${x.title} ${x.detail || ''}`],
  ['requirements', 'Requirement', (x) => x.text, (x) => x.text],
  ['gotchas', 'Gotcha', (x) => x.title, (x) => `${x.title} ${x.detail || ''}`],
  ['blockers', 'When stuck', (x) => x.blocker, (x) => `${x.blocker} ${x.what_to_do || ''}`],
];

const STOP = new Set('a an and are as at be by can for from has have in is it its of on or that the this to with you your'.split(' '));
const words = (s) => new Set(String(s || '').toLowerCase().match(/[a-z0-9]+(?:[.,][0-9]+)*/g)?.filter((w) => !STOP.has(w)) || []);
const nums = (s) => (String(s || '').match(/\d[\d,.]*/g) || []).map((n) => n.replace(/[,.]$/, '').replace(/,/g, '')).sort().join('|');
const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const get = (o, path) => path.split('.').reduce((v, k) => (v == null ? v : v[k]), o);

export function similarity(a, b) {
  const A = words(a), B = words(b);
  if (!A.size && !B.size) return 1;
  let both = 0;
  for (const w of A) if (B.has(w)) both++;
  return both / (A.size + B.size - both);
}

export function diffGuides(before, after) {
  const out = { since: before?.checked_on || before?.generated_at?.slice(0, 10) || null, added: [], changed: [], removed: [] };
  if (!before || !after) return out;

  for (const [path, name] of SUMMARY) {
    const a = get(before.summary, path), b = get(after.summary, path);
    if (a != null && b != null && norm(a) !== norm(b) && (nums(a) !== nums(b) || similarity(a, b) < 0.6)) out.changed.push({ what: name, before: String(a), after: String(b) });
  }

  for (const [key, name, title, text] of LISTS) {
    const olds = (before[key] || []).slice();
    for (const item of after[key] || []) {
      let best = -1, score = 0;
      olds.forEach((o, i) => {
        const s = Math.max(similarity(title(o), title(item)), similarity(text(o), text(item)));
        if (s > score) { score = s; best = i; }
      });
      if (best < 0 || score < 0.35) {
        out.added.push({ what: name, text: title(item) });
        continue;
      }
      const [old] = olds.splice(best, 1);
      const moved = nums(text(old)) !== nums(text(item))
        || (old.evidence && item.evidence && old.evidence !== item.evidence)
        || (old.severity && item.severity && old.severity !== item.severity)
        || similarity(text(old), text(item)) < 0.5;
      if (moved) out.changed.push({ what: name, before: label(old, title, text), after: label(item, title, text) });
    }
    for (const o of olds) out.removed.push({ what: name, text: title(o) });
  }

  const urls = (g, k) => new Set((g[k] || []).map((x) => x.url));
  for (const [k, name] of [['sources', 'Source'], ['community', 'Developer post']]) {
    const A = urls(before, k), B = urls(after, k);
    for (const x of after[k] || []) if (!A.has(x.url)) out.added.push({ what: name, text: x.title, url: x.url });
    for (const x of before[k] || []) if (!B.has(x.url)) out.removed.push({ what: name, text: x.title, url: x.url });
  }
  return out;
}

function label(x, title, text) {
  const t = text(x) === title(x) ? title(x) : `${title(x)}: ${text(x).slice(title(x).length).trim()}`;
  const s = t.length > 160 ? `${t.slice(0, 157).replace(/\s+\S*$/, '')}…` : t;
  return x.evidence ? `${s} [${x.evidence}]` : s;
}
