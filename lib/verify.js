// Evidence checks that run on every guide (curated or live) before it is shown.
// The model is not trusted to grade its own evidence, so code does it:
//  1. A claim may only cite source ids that exist.
//  2. Live guides may only cite pages the agent actually fetched or found in search
//     (stops invented links).
//  3. A claim with no source is shown as "unverified", whatever the model said.
//  4. If a sourced claim states a number (days, users, hours) and we hold the cited page's text,
//     the number must appear in that text, or the claim is flagged "check this".
//  5. A claim may also cite a developer post (C1, C2…) that survived check 2. A claim backed only
//     by developer posts is shown as "reported", never as "sourced".
//  6. Source ids written into free text (agent_vs_you, blockers) that don't exist are removed.
//  7. "When you're stuck" items that carry a sources list are graded like any other claim.
//  8. If none of the official sources is on the product's own site, the guide carries a warning.

const CLAIM_LISTS = ['steps', 'requirements', 'gotchas'];

export function verifyGuide(guide, { pageText = {}, allowedUrls = null } = {}) {
  const notes = [];
  const sources = (guide.sources || []).filter((s) => {
    if (!s.url || !/^https:\/\//.test(s.url)) {
      notes.push(`Dropped source ${s.id}: not an https link.`);
      return false;
    }
    if (allowedUrls && !allowedUrls.has(normalize(s.url))) {
      notes.push(`Dropped source ${s.id} (${s.url}): the agent never opened or found it.`);
      return false;
    }
    return true;
  });
  const ids = new Set(sources.map((s) => s.id));
  const byId = Object.fromEntries(sources.map((s) => [s.id, s]));

  const community = (guide.community || []).filter((c) => {
    if (allowedUrls && !allowedUrls.has(normalize(c.url))) {
      notes.push(`Dropped community post ${c.url}: not in search results.`);
      return false;
    }
    return /^https:\/\//.test(c.url || '');
  });
  const postIds = new Set(community.map((c) => c.id).filter(Boolean));

  const unverified = new Set(guide.evidence?.unverified || []);
  for (const list of [...CLAIM_LISTS, 'blockers']) {
    for (const claim of guide[list] || []) {
      if (list === 'blockers' && !Array.isArray(claim.sources)) continue; // older guides: free text only
      const all = (claim.sources || []).filter((id) => ids.has(id) || postIds.has(id));
      if ((claim.sources || []).length !== all.length) notes.push(`Removed unknown source ids from "${label(claim)}".`);
      claim.sources = all;
      const cited = all.filter((id) => ids.has(id));
      if (claim.evidence === 'tested') continue;
      if (!cited.length && all.length) {
        claim.evidence = 'reported';
        continue;
      }
      if (!cited.length) {
        claim.evidence = 'unverified';
        unverified.add(label(claim));
        continue;
      }
      claim.evidence = claim.evidence === 'unverified' ? 'unverified' : 'sourced';
      const nums = numbersIn(`${claim.title || ''} ${claim.text || ''} ${claim.detail || ''} ${claim.blocker || ''} ${claim.what_to_do || ''}`);
      const texts = cited.map((id) => pageText[byId[id].url]).filter(Boolean);
      if (nums.length && texts.length) {
        const haystack = texts.join('\n');
        const missing = nums.filter((n) => !haystack.includes(n));
        if (missing.length) {
          claim.evidence = 'check';
          unverified.add(`${label(claim)} (number${missing.length > 1 ? 's' : ''} ${missing.join(', ')} not found in the cited page)`);
        }
      }
    }
  }

  // Free-text fields can mention ids too ("(S1, C9)"); drop the ones that don't exist.
  const known = new Set([...ids, ...postIds]);
  const scrub = (t) => scrubIds(t, known);
  const agentVsYou = guide.agent_vs_you && {
    agent: (guide.agent_vs_you.agent || []).map(scrub),
    you: (guide.agent_vs_you.you || []).map(scrub),
  };
  const blockers = (guide.blockers || []).map((b) => ({ ...b, blocker: scrub(b.blocker), what_to_do: scrub(b.what_to_do) }));
  const auth = ['oauth', 'api_key', 'none', 'mixed'].includes(guide.auth) ? guide.auth : undefined;
  const siteWarning = offSiteWarning({ ...guide, sources });

  return {
    ...guide,
    ...(auth ? { auth } : {}),
    site_warning: siteWarning,
    ...(agentVsYou ? { agent_vs_you: agentVsYou } : {}),
    blockers,
    sources,
    community,
    evidence: { ...(guide.evidence || {}), unverified: [...unverified] },
    verifier_notes: notes,
  };
}

// Numbers worth checking: "10", "100", "2-3", "6" — skip years and step numbers under 2.
export function numbersIn(text) {
  const out = new Set();
  for (const m of text.matchAll(/\b(\d{1,4})(?:\s*[-–]\s*(\d{1,4}))?\b/g)) {
    const n = Number(m[1]);
    if (n >= 1900 && n <= 2100) continue;
    if (n < 2 && !m[2]) continue;
    out.add(m[1]);
    if (m[2]) out.add(m[2]);
  }
  return [...out];
}

export function normalize(url) {
  try {
    const u = new URL(url);
    u.hash = '';
    return `${u.hostname.replace(/^www\./, '')}${u.pathname.replace(/\/$/, '')}${u.search}`.toLowerCase();
  } catch {
    return String(url).toLowerCase();
  }
}

// Remove citation ids that point at nothing, then tidy the brackets and commas left behind.
export function scrubIds(text, known) {
  if (typeof text !== 'string') return text;
  return text
    .replace(/\b([SC]\d{1,3})\b/g, (m) => (known.has(m) ? m : ''))
    .replace(/\(\s*(?:,\s*)*\)/g, '')
    .replace(/\(\s*,\s*/g, '(')
    .replace(/,\s*(?:,\s*)+/g, ', ')
    .replace(/,\s*\)/g, ')')
    .replace(/\s+([.,;])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

// A short name for a claim; cut long text at a word boundary rather than mid-word.
export function label(claim) {
  if (claim.title) return claim.title;
  if (claim.blocker) return claim.blocker;
  const t = String(claim.text || '').trim();
  if (t.length <= 90) return t;
  return `${t.slice(0, 90).replace(/\s+\S*$/, '')}…`;
}

// Words that name the product, minus words every app name shares.
const GENERIC = new Set(['api', 'apis', 'app', 'apps', 'the', 'and', 'for', 'oauth', 'sdk', 'inc', 'llc', 'ltd', 'developer', 'developers', 'platform', 'integration', 'cloud', 'online', 'model', 'models', 'docs', 'www', 'com', 'org', 'net', 'dev', 'io', 'ai', 'co']);
const productWords = (s) => (String(s || '').toLowerCase().match(/[a-z0-9]+/g) || []).filter((w) => w.length >= 3 && !GENERIC.has(w));
const siteOf = (url) => {
  try {
    const parts = new URL(url).hostname.replace(/^www\./, '').split('.');
    return parts.slice(-2).join('.');
  } catch {
    return '';
  }
};

// The Meta Muse run read only facebook.com pages for a product that lives on meta.ai: the guide
// was about the wrong thing. Flag a guide when no official source is on a site whose name shares a
// word with the product or sits on the product's own homepage domain.
export function offSiteWarning(guide) {
  const official = (guide.sources || []).filter((s) => s.kind === 'official' && s.url);
  if (!official.length) return null;
  const words = productWords(guide.app);
  const home = guide.homepage ? siteOf(guide.homepage) : '';
  const onSite = (s) => {
    const host = (() => { try { return new URL(s.url).hostname.toLowerCase(); } catch { return ''; } })();
    return (home && siteOf(s.url) === home && words.some((w) => home.includes(w))) || words.some((w) => host.includes(w));
  };
  if (!words.length || official.some(onSite)) return null;
  const sites = [...new Set(official.map((s) => siteOf(s.url)).filter(Boolean))].slice(0, 3);
  return `Every official source is on ${sites.join(', ')}, which doesn't look like ${guide.app}'s own site. This guide may describe a related product. Check the sources, or research again with the product's website.`;
}
