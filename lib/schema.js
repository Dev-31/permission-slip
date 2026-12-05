// The guide format, shared by curated guides, the live agent and the UI.

export const GUIDE_SCHEMA = `{
  "category": "e.g. Productivity, Developer tools, Google Workspace",
  "auth": "oauth | api_key | none | mixed: how third-party apps get access, as the sources show it",
  "homepage": "https://...",
  "summary": {
    "one_liner": "one sentence: what getting an OAuth app ready looks like for this provider",
    "difficulty": 1-5,
    "difficulty_label": "Easy | Moderate | Hard | Very hard",
    "difficulty_reason": "one sentence",
    "time_to_first_test": "e.g. 15 minutes",
    "time_to_production": "e.g. 1-3 weeks, including review",
    "approval": { "needed": "yes | no | depends", "wait": "e.g. 5-10 business days", "basis": "what the estimate rests on", "confidence": "high | medium | low" },
    "start_here": "the single first action, with where to click"
  },
  "paths": [ { "name": "path name", "when": "when to take it", "effort": "short" } ],
  "steps": [ { "title": "...", "detail": "...", "who": "agent | you | both", "time": "e.g. 10 min", "sources": ["S1"] } ],
  "requirements": [ { "text": "...", "sources": ["S2"] } ],
  "gotchas": [ { "title": "...", "detail": "...", "severity": "high | medium | low", "sources": ["S1"] } ],
  "blockers": [ { "blocker": "what goes wrong", "what_to_do": "how to get unstuck", "sources": ["S1"] } ],
  "agent_vs_you": { "agent": ["things an agent can do for the developer"], "you": ["things only the developer can do"] },
  "composio": {
    "own_app_checks": [ { "signal": "reason you'd need your own OAuth app instead of Composio's shared one", "applies": "yes | maybe | no", "note": "provider-specific note" } ],
    "switching": ["short steps for moving from Composio's shared app to your own"],
    "sources": ["S0"]
  },
  "community": [ { "id": "C1", "kind": "reddit | stackoverflow | github | hackernews | x | forum", "title": "...", "url": "https://... exactly as given", "date": "YYYY-MM-DD or empty", "summary": "one line", "informs": "approval-time | gotcha | setup" } ],
  "evidence": { "corrected": ["things the sources contradict in common advice"], "unverified": ["what you could not confirm"] }
}`;

export const COMPOSIO_SOURCE = {
  title: 'Composio docs: When to use your own developer credentials',
  url: 'https://docs.composio.dev/docs/custom-app-vs-managed-app',
};

// Facts from Composio's own docs (read Dec 5, 2026). Given to the writer as source S0.
export const COMPOSIO_FACTS = `Composio's managed OAuth apps are shared with other customers, so provider rate limits can tighten as usage grows; some limits apply per OAuth app, so your own app gets separate quota.
Users see Composio's app name on the provider's consent screen. The Connect Link page itself can be white-labeled.
Scopes can only be adjusted within what Composio's app requests; anything else needs your own app.
Faster polling triggers need your own app. Self-hosted or regional instances need your own app.
Some OAuth toolkits have no managed app at all; check the toolkit's composio_managed_auth_schemes.
To switch: register an app in the provider's developer portal (this includes the provider's app review), add the redirect URI https://backend.composio.dev/api/v3/toolkits/auth/callback, paste the Client ID and Client Secret into a custom auth config in Composio, and pass the auth config ID per toolkit. Toolkits you leave out keep managed auth.
Existing managed connections keep working until moved, but each user must reconnect once after you switch, so switching early means fewer reconnections.
Composio suggests your own credentials for toolkits with consent screens (GitHub, Google, Slack) and managed auth for the rest.`;
