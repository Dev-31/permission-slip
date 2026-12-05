// Offline stand-ins so the full pipeline and UI run with no API keys (LLM_PROVIDER=mock).
// Mock output is labeled as a demo everywhere it shows. It is not research.

export function mockPlan(input) {
  const name = String(input).replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '').split('.')[0] || 'Example';
  const app = name.charAt(0).toUpperCase() + name.slice(1);
  return {
    app_name: app,
    homepage: 'https://example.com',
    docs_domains: ['example.com'],
    doc_queries: [`${app} create OAuth app`, `${app} OAuth app review`],
    probes: [{ what: 'Example homepage', url: 'https://example.com/' }],
  };
}

export function mockSearch(query) {
  if (query.includes('site:reddit.com')) {
    return [{ title: 'Demo thread: how long did your OAuth review take?', url: 'https://www.reddit.com/r/webdev/comments/demo/', snippet: 'Demo data, not a real thread.' }];
  }
  return [{ title: 'Example Domain', url: 'https://example.com/', snippet: 'Example Domain. This domain is for use in documentation examples.' }];
}

export function mockGuide(input, plan) {
  return {
    category: 'Demo',
    auth: 'oauth',
    homepage: plan.homepage,
    summary: {
      one_liner: `Demo mode: no AI model key is set, so this is a placeholder guide for "${input}", not research.`,
      difficulty: 2,
      difficulty_label: 'Moderate',
      difficulty_reason: 'Placeholder value from demo mode.',
      time_to_first_test: '15 minutes (demo)',
      time_to_production: 'unknown (demo)',
      approval: { needed: 'depends', wait: 'unknown', basis: 'Demo mode, nothing was researched.', confidence: 'low' },
      start_here: 'Set GEMINI_API_KEY (or another model key) in .env, then generate again.',
    },
    paths: [],
    steps: [
      { title: 'Open the example page', detail: 'Demo step that cites a real fetched page.', who: 'agent', time: '1 min', sources: ['S1'] },
      { title: 'Wait 3 days for review', detail: 'Demo step with a number the cited page does not contain, to show the checker.', who: 'you', time: '3 days', sources: ['S1'] },
      { title: 'A step with no source', detail: 'Demo step with no citation, shown as unverified.', who: 'you', time: '5 min', sources: [] },
    ],
    requirements: [{ text: 'A redirect URI (demo).', sources: ['S9'] }],
    gotchas: [],
    blockers: [],
    agent_vs_you: { agent: ['Research the docs (demo)'], you: ['Sign in to the provider console (demo)'] },
    composio: {
      own_app_checks: [{ signal: 'You want your app name on the consent screen', applies: 'maybe', note: 'Demo.' }],
      switching: ['Register your own app and add the Composio redirect URI (demo).'],
      sources: ['S0'],
    },
    community: [
      { id: 'C1', kind: 'reddit', title: 'Demo thread: how long did your OAuth review take?', url: 'https://www.reddit.com/r/webdev/comments/demo/', date: '', summary: 'Demo data, not a real thread.', informs: 'approval-time' },
      { id: 'C2', kind: 'reddit', title: 'Invented link', url: 'https://www.reddit.com/r/made-up/', date: '', summary: 'The checker should drop this one.', informs: 'gotcha' },
    ],
    evidence: { corrected: [], unverified: [] },
  };
}
