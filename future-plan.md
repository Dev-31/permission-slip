# Future plan

Ideas parked for after the take-home. None is built.

- **Shared daily cache:** store each recheck result for a day (Vercel KV or a similar store), so every visitor gets the same answer and a guide is researched once a day at most. Needs a store connected to the Vercel project.
- **Scheduled re-checks:** run Recheck weekly on every guide in the library and keep the newest version. Needs the shared store and a Vercel cron job; costs a few model calls only for pages that changed.
- **Policy-change watcher:** follow providers' developer changelogs and policy pages and flag guides whose sources changed. Builds on the page fingerprints Recheck already stores.
- **Approval tracker:** a developer logs when they submitted for review and when they were approved, and the guide shows real wait times next to the official ones. Needs a store and a small form.
- **Rejection pre-check:** before submitting for review, check the app's privacy policy, scopes and demo video plan against the provider's known rejection reasons. One extra model call per check.
