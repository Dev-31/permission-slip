import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyGuide, numbersIn, normalize } from '../lib/verify.js';

const base = () => ({
  sources: [
    { id: 'S1', title: 'Docs', url: 'https://docs.example.com/oauth' },
    { id: 'S2', title: 'Made up', url: 'https://docs.example.com/never-opened' },
  ],
  steps: [
    { title: 'Register', detail: 'Takes 5 minutes', sources: ['S1'] },
    { title: 'Wait 9 days', detail: 'Review', sources: ['S1'] },
    { title: 'No source', detail: 'Trust me', sources: [] },
    { title: 'Ghost source', detail: 'x', sources: ['S7'] },
  ],
  requirements: [],
  gotchas: [],
  community: [
    { url: 'https://www.reddit.com/r/dev/comments/real/', title: 'real' },
    { url: 'https://www.reddit.com/r/dev/comments/invented/', title: 'invented' },
  ],
});

test('drops sources and posts the agent never saw', () => {
  const allowed = new Set([normalize('https://docs.example.com/oauth'), normalize('https://reddit.com/r/dev/comments/real')]);
  const g = verifyGuide(base(), { allowedUrls: allowed });
  assert.deepEqual(g.sources.map((s) => s.id), ['S1']);
  assert.deepEqual(g.community.map((c) => c.title), ['real']);
});

test('claims with no or unknown sources are unverified', () => {
  const g = verifyGuide(base());
  assert.equal(g.steps[2].evidence, 'unverified');
  assert.equal(g.steps[3].evidence, 'unverified');
  assert.deepEqual(g.steps[3].sources, []);
});

test('numbers must appear in the cited page', () => {
  const g = verifyGuide(base(), { pageText: { 'https://docs.example.com/oauth': 'Registration takes about 5 minutes.' } });
  assert.equal(g.steps[0].evidence, 'sourced');
  assert.equal(g.steps[1].evidence, 'check');
  assert.ok(g.evidence.unverified.some((u) => u.includes('9')));
});

test('numbersIn skips years and lone ones, keeps ranges', () => {
  assert.deepEqual(numbersIn('In 2026, 1 app waits 2-3 weeks for 100 users'), ['2', '3', '100']);
});
