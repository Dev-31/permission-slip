// Evidence checks that run on every guide (curated or live) before it is shown.
// The model is not trusted to grade its own evidence, so code does it:
//  1. A claim may only cite source ids that exist.
//  2. Live guides may only cite pages the agent actually fetched or found in search
//     (stops invented links).
//  3. A claim with no source is shown as "unverified", whatever the model said.
//  4. If a sourced claim states a number (days, users, hours) and we hold the cited page's text,
//     the number must appear in that text, or the claim is flagged "check this".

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

  const unverified = new Set(guide.evidence?.unverified || []);
  for (const list of CLAIM_LISTS) {
    for (const claim of guide[list] || []) {
      const cited = (claim.sources || []).filter((id) => ids.has(id));
      if ((claim.sources || []).length !== cited.length) notes.push(`Removed unknown source ids from "${label(claim)}".`);
      claim.sources = cited;
      if (claim.evidence === 'tested') continue;
      if (!cited.length) {
        claim.evidence = 'unverified';
        unverified.add(label(claim));
        continue;
      }
      claim.evidence = claim.evidence === 'unverified' ? 'unverified' : 'sourced';
      const nums = numbersIn(`${claim.title || ''} ${claim.text || ''} ${claim.detail || ''}`);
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

  const community = (guide.community || []).filter((c) => {
    if (allowedUrls && !allowedUrls.has(normalize(c.url))) {
      notes.push(`Dropped community post ${c.url}: not in search results.`);
      return false;
    }
    return /^https:\/\//.test(c.url || '');
  });

  return {
    ...guide,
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

function label(claim) {
  return claim.title || (claim.text || '').slice(0, 80);
}
