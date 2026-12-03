# Deploying the web app to Netlify

The PWA is a static build (`dist/`), so Netlify only hosts files. No user data reaches Netlify:
everything stays in the browser's IndexedDB. Sync with your own server is not available on the
Netlify origin (see [DECISIONS.md](DECISIONS.md)).

All build settings live in [`netlify.toml`](../netlify.toml), so the Netlify UI needs no build settings:

| Setting | Value |
| --- | --- |
| Build command | `npm run build` (type check + Vite build) |
| Publish directory | `dist` |
| Node | 22 (`engines` requires ≥ 22.18) |
| Redirects | every path → `/index.html` (single-page app) |
| Caching | `sw.js`, `sw-notifications.js` and the manifest are always revalidated; `/assets/*` is immutable |
| Skipped builds | pushes that only change `ios/`, `android/`, `docs/`, `design/`, `tests/` or `*.md` |

## Continuous deployment from GitHub

1. Push the repository to GitHub (`main` is the production branch).
2. In Netlify, open the existing site → **Site configuration → Build & deploy → Continuous
   deployment → Link repository**. If the site has no repository yet, choose **GitHub**, authorize
   the Netlify app for this repository only, and pick it.
3. Branch to deploy: `main`. Leave the build command and publish directory empty, because
   `netlify.toml` overrides them.
4. Deploy. After that:
   - every push to `main` deploys production;
   - every pull request gets a **deploy preview** URL, posted as a check on the PR.

## Checks before a deploy

```bash
npm run typecheck && npm run lint && npm test
```

Netlify runs only the build. Tests and lint do not run there.

## Updates for installed PWAs

`sw.js` is never cached, so an installed app finds a new version on its next start and shows the
update banner. If an old version stays, reload the app once.
