// Cuts what goes to the model down to what matters, so a run spends tokens on evidence, not on
// navigation menus, cookie banners and the same paragraph repeated across five docs pages.
//   1. split each page into paragraphs and drop exact and near-duplicates across all pages
//   2. score each paragraph for OAuth-setup relevance (keywords, numbers, durations)
//   3. keep each page's best paragraphs, in their original order, until the page's share of the
//      token budget is used. Pages keep their order and ids, so citations still line up.
// The number check in verify.js runs against the FULL page text, not this excerpt.

import crypto from 'node:crypto';
import { estimateTokens } from './llm.js';

// A fingerprint of a page's text, stored with each guide so a recheck can tell whether the page
// changed without keeping (or re-sending) the page. Whitespace and case don't count as a change.
export function hashText(text) {
  return crypto.createHash('sha256').update(String(text || '').replace(/\s+/g, ' ').trim().toLowerCase()).digest('hex').slice(0, 24);
}

const KEYWORDS = [
  'oauth', 'client id', 'client secret', 'redirect', 'callback', 'scope', 'consent', 'verification', 'verify',
  'review', 'approval', 'approve', 'submit', 'marketplace', 'publish', 'public', 'private', 'install',
  'token', 'refresh', 'expire', 'expiry', 'lifetime', 'rate limit', 'quota', 'limit', 'privacy policy',
  'terms', 'domain', 'business days', 'weeks', 'days', 'hours', 'restricted', 'sensitive', 'security assessment',
  'audit', 'test users', 'testing', 'production', 'developer console', 'app registration', 'create an app',
];

const norm = (p) => p.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function scoreParagraph(p) {
  const t = p.toLowerCase();
  let score = 0;
  for (const k of KEYWORDS) if (t.includes(k)) score += k.includes(' ') ? 2 : 1;
  if (/\b\d+\s*(business\s+)?(days?|weeks?|hours?|minutes?|months?|users?)\b/i.test(p)) score += 4;
  if (/https?:\/\//.test(p)) score += 1;
  if (p.length < 40) score -= 2; // menu items, headings on their own
  return score;
}

// pages: [{ id, text }] -> Map(id -> excerpt). budgetTokens is shared across pages.
export function trimPages(pages, budgetTokens = 12000) {
  const seen = new Set();
  const perPage = pages.map((pg) => {
    const paras = String(pg.text || '').split(/\n+/).map((x) => x.trim()).filter(Boolean);
    const kept = [];
    paras.forEach((p, i) => {
      const key = norm(p).slice(0, 160);
      if (!key || seen.has(key)) return;
      seen.add(key);
      kept.push({ i, p, s: scoreParagraph(p) });
    });
    return { id: pg.id, kept };
  });
  const share = Math.max(400, Math.floor(budgetTokens / Math.max(1, pages.length)));
  const out = new Map();
  for (const { id, kept } of perPage) {
    let used = 0;
    const chosen = [];
    for (const k of [...kept].sort((a, b) => b.s - a.s || a.i - b.i)) {
      if (k.s <= 0 && chosen.length) continue;
      const cost = estimateTokens(k.p);
      if (used + cost > share) continue;
      chosen.push(k);
      used += cost;
    }
    out.set(id, chosen.sort((a, b) => a.i - b.i).map((k) => k.p).join('\n'));
  }
  return out;
}

// Text from the web goes into the prompt as data. Strip anything that could pose as our own
// delimiters, so a page can't "close" its block and talk to the model as if it were us.
export function asData(text) {
  return String(text || '').replace(/<\/?\s*(untrusted|source|post)[^>]*>/gi, '').replace(/```/g, "'''");
}
