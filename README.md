# Permission Slip

**How long until your agent can connect to an app?** Type an app name or website. An agent reads the provider's own docs, tries the real OAuth endpoints, finds what developers say about it (Reddit, Stack Overflow, GitHub issues, Hacker News, vendor forums), and writes a shareable guide that marks every claim as **tested**, **sourced**, **check this** or **unverified**.

It ships with three curated guides I checked by hand against the official docs, picked because they fail in different ways:

| App | Difficulty | Provider review | What makes it hard |
| --- | --- | --- | --- |
| Google (Gmail, Drive, Calendar) | Hard | Depends on scopes: none, ~10 business days, or ~6 weeks plus a yearly paid security assessment | The scope tier decides everything; 100-user lifetime cap while unverified |
| GitHub | Easy | None | Your users' org owners must approve OAuth apps; token expiry changed in Aug 2026 |
| Notion | Moderate | None (Marketplace listing optional, 5-10 business days) | Users must pick pages, or a "working" connection sees nothing |

## Run it

```bash
npm install
cp .env.example .env   # add GEMINI_API_KEY (or another model key), or leave empty for demo mode
npm start              # http://localhost:3000
npm test               # offline: mock LLM and mock search
```

Node 20+. No build step. Search needs no key: it uses [Agent Reach](https://github.com/Panniantong/Agent-Reach) if installed, otherwise Exa's free hosted search that Agent Reach itself calls. Optional, for Reddit search through Agent Reach: install it with its own [install guide](https://github.com/Panniantong/Agent-Reach) (the PyPI package named `agent-reach` is a different project).

Default model is Gemini `gemini-3.8-flash`, which works on Gemini's free tier. A guide takes about two model calls. Developers report a free-tier cap of about 20 requests a day on it, so on a 429 the app retries once on `gemini-3.5-flash-lite`, which has a larger free allowance. Free-tier prompts may be used by Google to improve its products.

With no keys, the curated guides are real and new guides are clearly labelled demo placeholders, so the whole pipeline and UI can be tried offline.

## How it works

```
plan → read official docs → probe endpoints → what developers say → write → verify
```

- **Plan** (LLM): resolve the app, its docs domains, search queries and public endpoints to probe.
- **Docs**: web search, keep only hits on the provider's own domains, fetch up to 6 pages.
- **Probe**: GET the authorize URL, OIDC discovery document and console without credentials. A redirect or a "missing parameter" error proves the endpoint is live. Nothing is created.
- **What developers say**: `site:` searches across Reddit, Stack Overflow, GitHub, HN and forums, plus Agent Reach's Reddit search when it's installed (X too, if you've logged it in locally and set `AGENT_REACH_SOCIAL=reddit,x`). Each post becomes a card with its date, a one-line summary, what it informs (approval time, a gotcha, setup) and a link to open the thread. "Dig further" links run the same search on each site.
- **Write** (LLM): a guide in a fixed schema (`lib/schema.js`), citing source ids on every step, requirement and gotcha.
- **Verify** (code, not the model): drops sources and posts the agent never opened or found; removes unknown source ids; marks uncited claims unverified; and if a claim states a number, that number must appear in the cited page or the claim is flagged "check this".

Progress streams to the page over Server-Sent Events. Every guide has a shareable link and a Markdown download. Library guides link to `/g/<app>`; an agent guide's link carries the guide itself after `#guide=` (compressed, about 2-5 KB), so it opens on any device without a database. A guide opened from such a link says so and suggests a Recheck, since anyone can edit a link. Each guide shows how third-party apps get in (OAuth app, API key or none), and warns when none of its official sources is on the product's own site.

**Recheck** brings a guide up to date cheaply. Each guide stores a fingerprint of every page it read. Recheck reloads those pages (no search) and stops with zero model calls if none changed. Otherwise the small model compares only the changed pages with the claims that cite them, and the main model rewrites only the claims it flags. The code checker then runs again, and the page shows what changed since the last check. The browser keeps the guides you opened, so you can come back weeks later and recheck the version you read.

Every guide answers the four questions in the brief: how hard, how long (including the review wait, with its basis and confidence), what can block you and how to get unstuck, and what an agent can do versus where you take over.

## Reliability, cost and safety

- **Token use:** planning runs on a small model (`gemini-3.5-flash-lite`), so each guide spends one call of the main model. Page text is cut to the paragraphs about OAuth setup, review and limits, with duplicates across pages removed, inside a per-run budget (`RUN_TOKEN_BUDGET`, default 40,000 tokens). The run shows tokens in and out live, and each guide keeps its count.
- **Reliability:** model calls retry with backoff on rate limits and outages, then fall back to a second model. Every reply is shape-checked; a malformed one gets one repair call that resends only the bad reply, not the sources. Searches and pages are cached on disk for 24 hours, and identical requests in flight share one call.
- **SSRF:** every URL the agent fetches or probes (from the model's plan, search results or redirects) must be https on the default port and resolve only to public addresses. Loopback, private ranges, link-local (cloud metadata), CGNAT and reserved space are refused, including IPv4 written inside IPv6 (`[::ffff:127.0.0.1]`) and host names with a trailing dot, redirects are checked hop by hop, and bodies are capped at 2 MB. A DNS-rebinding race between the check and the fetch remains possible; nothing secret is reachable through those requests.
- **Prompt injection:** web pages and forum posts go to the model inside `<untrusted>` blocks it's told never to obey, and code then drops any link the agent never actually found, so a page can't plant a phishing link in a guide.
- **XSS:** every model-written string is escaped before it's rendered, links must be https, and a Content-Security-Policy allows only the app's own scripts.
- **Shared links:** a guide inside a link is size-capped (a compressed bomb is cut off), shape-checked, must match the page's slug, can't claim to be a hand-checked library guide, is rendered through the same escaping, and is never saved in the visitor's browser.
- **Abuse and cost:** live runs are limited per visitor per hour (`RUNS_PER_HOUR`, default 5) and to 2 at once; cached guides are free. Error messages in the browser never include the provider's raw reply.
- **Secrets:** keys live only in `.env` (or Vercel's environment settings), which is git-ignored. A secret scan of the full git history (detect-secrets plus key patterns) found nothing, and `npm audit` reports no known vulnerabilities.

## Key decisions

- **A fixed pipeline, not a free-roaming agent.** Every run does the same checks in the same order, so guides are comparable and failures are visible per stage. The model only does judgment work (planning, reading, writing).
- **Evidence is graded in code.** A model grading its own citations is the failure mode this tool exists to avoid.
- **Approval time is the headline.** It's what developers can't find in docs. Each estimate states its basis (official statement vs. developer reports) and a confidence level, and developer posts sit next to it as evidence.
- **Composio-specific advice in every guide.** "Do I need my own app yet?" lists the signals from Composio's docs (consent-screen branding, shared rate limits, scopes outside the managed app, toolkits with no managed app) and "Switching from Composio's shared app" covers the redirect URI and the one-time reconnect. Composio's docs are source S0 in every guide.
- **Reddit through search engines, not Reddit's API.** Reddit stopped taking new public API requests on Oct 31, 2026 and closes access for unregistered apps from Jan 12, 2027, so `site:reddit.com` search is the durable route.
- **Pluggable providers, no SDKs.** Anthropic, OpenAI-compatible (OpenAI, OpenRouter, Groq, Ollama) or Gemini for the LLM; Agent Reach or Exa (keyless), or Tavily, Brave or Serper for search; plain `fetch` throughout. Docs pages that need JavaScript are re-read through Jina Reader (or Agent Reach's `web read`).
- **Plain Node and vanilla JS.** One dependency (rough.js), so it runs anywhere and reads in one sitting.

## What I verified, corrected, or couldn't confirm

**Tested:** Google's OIDC discovery document and authorize endpoint answered live; Notion's authorize endpoint redirects to its install page.

**Corrected against common advice:**
- GitHub OAuth app tokens no longer "never expire": since Aug 14, 2026 new apps get 8-hour access and 6-month refresh tokens, and up to 10 callback URLs.
- Google's often-quoted ~$500 security assessment is a 2024 forum report; Google says the assessor sets the price. Google's 6-week restricted-scope estimate excludes that assessment.
- Notion connections are now made in the Developer portal, not the older integrations page.

**Unverified:** no real Google Cloud project, GitHub app or Notion connection was created (the brief rules out paid accounts and approvals); my sandbox couldn't reach GitHub's endpoints; Reddit threads didn't surface in my searches for these three apps, so their developer posts come from Google's forums, Google Groups, GitHub discussions and the n8n and Zapier forums; which scopes Composio's managed apps request wasn't checked.

## Limitations

- Live guides are only as good as search results. Docs behind JavaScript or bot checks fall back to the search snippet, and the guide says so.
- The number check catches invented figures, not wrong interpretations of real ones.
- Keyless search is rate-limited by Exa; for heavy use set a Tavily, Brave or Serper key.
- X search through Agent Reach reuses a browser login on the machine running it, so it's off by default and not for a hosted deploy.
- Approval times for most providers are developer reports, not commitments; guides say which.
- No accounts, no queue, no cache beyond 7 days per app; two live runs at a time.
- On Vercel, agent guides live in one server instance's temporary storage, so they're also kept in the browser that made or opened them, and shared links carry the guide. The per-visitor run limit is also per instance. A shared store would fix both; see `future-plan.md`.

## Ideas I'd build next

More in `future-plan.md`.

1. **Crowdsourced approval tracker.** Let developers log "submitted / approved" dates per provider and scope tier, so wait estimates come from real data instead of forum anecdotes.
2. **Rejection pre-check.** Paste your homepage, privacy policy and scope list; the agent checks them against the provider's review rules before you submit.
3. **"When to switch" alerts for Composio users.** Watch a project's connection count and rate-limit errors, and suggest starting the provider review before the shared app becomes the bottleneck.

## Open-source used

- [rough.js](https://github.com/rough-stuff/rough) (MIT) for the hand-drawn boxes, meters and underlines.
- [Agent Reach](https://github.com/Panniantong/Agent-Reach) (MIT) for keyless web search, page reading and Reddit search, called as a CLI. Not bundled.
- Looked at for ideas, not copied: [DoodleCSS](https://github.com/chr15m/DoodleCSS) (MIT), [wired-elements](https://github.com/rough-stuff/wired-elements) (MIT), [gpt-researcher](https://github.com/assafelovic/gpt-researcher) (Apache-2.0), [deep-research](https://github.com/dzhng/deep-research) (MIT), [grant](https://github.com/simov/grant) (MIT, OAuth config for 200+ providers).
- Fonts: Caveat and Patrick Hand (SIL Open Font License) via Google Fonts.
