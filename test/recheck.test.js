import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.LLM_PROVIDER = 'mock';
process.env.SEARCH_PROVIDER = 'mock';
process.env.DATA_DIR ||= fs.mkdtempSync(path.join(os.tmpdir(), 'pslip-re-'));

const { recheckGuide, hashText } = await import('../lib/recheck.js');
const { diffGuides } = await import('../public/diff.js');
const { offSiteWarning, verifyGuide } = await import('../lib/verify.js');

const PAGE1 = 'Create an app in the console. Review takes 5 business days. '.repeat(10);
const PAGE2 = 'Tokens expire after 60 minutes. Refresh tokens last 30 days. '.repeat(10);

function guide() {
  return {
    slug: 'acme', app: 'Acme', kind: 'live', checked_on: '2026-11-01', generated_at: '2026-11-01T10:00:00Z', auth: 'oauth',
    summary: { one_liner: 'OAuth app with review.', difficulty: 3, difficulty_label: 'Moderate', start_here: 'Open the console.', time_to_production: '1 week', approval: { needed: 'yes', wait: '5 business days', confidence: 'medium' } },
    steps: [
      { title: 'Submit for review', detail: 'Review takes 5 business days.', who: 'you', time: '5 days', sources: ['S1'], evidence: 'sourced' },
      { title: 'Refresh tokens', detail: 'Tokens expire after 60 minutes.', who: 'agent', time: '1 min', sources: ['S2'], evidence: 'sourced' },
    ],
    requirements: [], gotchas: [], blockers: [],
    sources: [
      { id: 'S0', title: 'Composio', url: 'https://docs.composio.dev/docs/custom-app-vs-managed-app', kind: 'composio' },
      { id: 'S1', title: 'Review', url: 'https://acme.example/review', kind: 'official' },
      { id: 'S2', title: 'Tokens', url: 'https://acme.example/tokens', kind: 'official' },
    ],
    community: [],
    evidence: { tested: [], corrected: [], unverified: [] },
    page_hashes: { 'https://acme.example/review': hashText(PAGE1), 'https://acme.example/tokens': hashText(PAGE2) },
  };
}
const pages = (map) => async (url) => (url in map ? { ok: !!map[url], text: map[url] || '', status: map[url] ? 200 : 404 } : { ok: false, status: 404 });

test('recheck with no page changes makes zero model calls and moves the check date', async () => {
  const g = await recheckGuide(guide(), () => {}, { fetchPage: pages({ 'https://acme.example/review': PAGE1, 'https://acme.example/tokens': `  ${PAGE2.toUpperCase()}\n` }) });
  assert.equal(g.recheck.usage.calls, 0);
  assert.equal(g.recheck.unchanged, 2);
  assert.equal(g.checked_on, new Date().toISOString().slice(0, 10));
  assert.deepEqual(g.steps.map((s) => s.detail), guide().steps.map((s) => s.detail));
  assert.equal(diffGuides(guide(), g).changed.length, 0);
});

test('only claims citing a changed page reach the model, and only flagged ones are rewritten', async () => {
  const PAGE1b = 'Create an app in the console. Review takes 10 business days. '.repeat(10);
  let compared = '';
  const g = await recheckGuide(guide(), () => {}, {
    fetchPage: pages({ 'https://acme.example/review': PAGE1b, 'https://acme.example/tokens': PAGE2 }),
    mocks: {
      compare: () => JSON.stringify({ affected: ['steps.0', 'steps.1', 'steps.9'], summary_affected: false, note: 'Review now takes 10 business days.' }),
      update: () => JSON.stringify({ updates: [{ ref: 'steps.0', item: { title: 'Submit for review', detail: 'Review takes 10 business days.', who: 'you', time: '10 days', sources: ['S1'] } }, { ref: 'steps.1', item: { title: 'hijack', detail: 'x', who: 'you', sources: [] } }] }),
    },
  });
  void compared;
  assert.equal(g.recheck.usage.calls, 2, 'one small compare call, one rewrite');
  assert.deepEqual(g.recheck.changed, ['S1']);
  assert.equal(g.steps[0].detail, 'Review takes 10 business days.');
  assert.equal(g.steps[0].evidence, 'sourced', 'number found in the new page');
  assert.equal(g.steps[1].detail, 'Tokens expire after 60 minutes.', 'a claim on an unchanged page is never rewritten');
  assert.equal(g.page_hashes['https://acme.example/review'], hashText(PAGE1b));
  const d = diffGuides(guide(), g);
  assert.equal(d.changed.length, 1);
  assert.match(d.changed[0].after, /10 business days/);
});

test('a changed page that changes no claim stops after one small call', async () => {
  const g = await recheckGuide(guide(), () => {}, {
    fetchPage: pages({ 'https://acme.example/review': `${PAGE1} New footer.`, 'https://acme.example/tokens': PAGE2 }),
    mocks: { compare: () => JSON.stringify({ affected: [], summary_affected: false, note: 'Only the footer changed.' }) },
  });
  assert.equal(g.recheck.usage.calls, 1);
  assert.equal(g.recheck.note, 'Only the footer changed.');
});

test('a source that no longer loads turns its claims to "check this"', async () => {
  const g = await recheckGuide(guide(), () => {}, { fetchPage: pages({ 'https://acme.example/review': null, 'https://acme.example/tokens': PAGE2 }) });
  assert.deepEqual(g.recheck.failed, ['S1']);
  assert.equal(g.steps[0].evidence, 'check');
  assert.equal(g.steps[1].evidence, 'sourced');
});

test('diff ignores rewording but catches numbers, labels, new and removed items', () => {
  const a = guide();
  const b = structuredClone(a);
  b.steps[1].detail = 'The tokens will expire after 60 minutes.';
  assert.equal(diffGuides(a, b).changed.length, 0, 'rewording is not a change');
  b.steps[1].evidence = 'check';
  b.steps.push({ title: 'Verify your domain', detail: 'Add a DNS record.', who: 'you', sources: [] });
  b.steps.splice(0, 1);
  b.summary.approval.needed = 'no';
  const d = diffGuides(a, b);
  assert.deepEqual(d.added.map((x) => x.text), ['Verify your domain']);
  assert.deepEqual(d.removed.map((x) => x.text), ['Submit for review']);
  assert.ok(d.changed.some((x) => x.what === 'Provider review needed' && x.after === 'no'));
  assert.ok(d.changed.some((x) => x.what === 'Step' && /\[check\]/.test(x.after)));
  assert.equal(d.since, '2026-11-01');
});

test('off-site warning: Meta Muse sourced from facebook.com is flagged, its own docs are not', () => {
  const src = (url) => [{ id: 'S0', url: 'https://docs.composio.dev/x', kind: 'composio' }, { id: 'S1', url, kind: 'official' }];
  assert.match(offSiteWarning({ app: 'Meta Muse', sources: src('https://developers.facebook.com/docs/app-review') }), /facebook\.com/);
  assert.equal(offSiteWarning({ app: 'Meta Muse', sources: src('https://dev.meta.ai/docs/quickstart') }), null);
  assert.equal(offSiteWarning({ app: 'Google', sources: src('https://support.google.com/cloud/answer/1') }), null);
  assert.equal(offSiteWarning({ app: 'Xero', homepage: 'https://www.xero.com', sources: src('https://developer.xero.com/docs') }), null);
  for (const f of ['google', 'github', 'notion']) {
    const g = JSON.parse(fs.readFileSync(new URL(`../guides/${f}.json`, import.meta.url)));
    assert.equal(verifyGuide(g).site_warning, null, f);
    assert.equal(g.auth, 'oauth', f);
  }
});

test('"When you\'re stuck" items with sources are graded; older free-text ones are left alone', () => {
  const g = verifyGuide({
    ...guide(),
    blockers: [
      { blocker: 'Anthropic SDK returns 404', what_to_do: 'Drop /v1 from the base URL.', sources: [] },
      { blocker: 'Timeouts', what_to_do: 'Use streaming.', sources: ['S2'] },
      { blocker: 'Old style', what_to_do: 'No sources field.' },
    ],
  });
  assert.equal(g.blockers[0].evidence, 'unverified');
  assert.equal(g.blockers[1].evidence, 'sourced');
  assert.equal(g.blockers[2].evidence, undefined);
});

test('recheck starts from the browser copy when it is newer than the server copy', async () => {
  const { preferServerCopy } = await import('../server.js');
  const held = { generated_at: '2026-12-01T00:00:00Z' };
  assert.equal(preferServerCopy(held, null), true);
  assert.equal(preferServerCopy(held, { generated_at: '2026-11-01T00:00:00Z' }), true);
  assert.equal(preferServerCopy(held, { generated_at: '2026-12-01T00:00:00Z', rechecked_at: '2026-12-05T10:00:00Z' }), false);
  assert.equal(preferServerCopy(undefined, { generated_at: '2026-12-01T00:00:00Z' }), false);
});
