# Deployment to GitHub Pages

The repository only stores source code. The workflow in `.github/workflows/deploy.yml` builds the static site and publishes it to GitHub Pages over HTTPS. No secrets or environment variables are involved. `turn-service.json` holds the built-in relay's TURN-only username and password (ExpressTURN free plan). They are visible in the page by design (see [SIGNALING.md](SIGNALING.md)); never put any account password or secret key in this project.

## One-time setup

1. Create a GitHub repository (for example `p2p-drive`) and push this project's `main` branch.
2. In the repository, go to **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
3. Under **Settings → Pages**, tick **Enforce HTTPS** (it is on by default for `github.io`). WebRTC and Web Crypto only work over HTTPS.
4. Push to `main`, or run the workflow by hand from the **Actions** tab.

The site will be at `https://<owner>.github.io/<repository>/`. If the repository is named exactly `<owner>.github.io`, it is served at the root instead: `https://<owner>.github.io/`.

## What the workflow does

1. `npm ci`
2. type check, lint, unit tests. Any failure stops the deploy.
3. `vite build` with base `/<repository>/`, or `/` when the repository is named `<owner>.github.io`, so asset URLs match the site path.
4. Checks that the built `index.html` contains the Content Security Policy.
5. Uploads `dist/` and deploys it with `actions/deploy-pages`. Only this job has `pages: write` and `id-token: write`.

Pull requests run steps 1–4 without deploying.

## Local production preview

```bash
npm run build
npm run preview        # http://localhost:4173/
```

`localhost` counts as a secure context, so WebRTC works there.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Blank page, 404s for `/assets/…` | The base path is wrong. The workflow sets it from the repository name; if you use a custom domain at the root, build with `--base /`. |
| "This browser is missing features…" | The page is not on HTTPS, or the browser is too old. Use the `https://` URL. |
| Pages tab shows no deployment | **Source** is not set to **GitHub Actions** (step 2). |
| `deploy` job: "Resource not accessible by integration" | The repository or organisation restricts Actions permissions. Allow workflows to use the `pages` and `id-token` permissions. |
| Devices never connect | They are on different networks without STUN/TURN. See [SIGNALING.md](SIGNALING.md#network-reachability-stun--turn). Both people must turn on the same option. |
| Connects at home but not on a work network | Firewalls that block UDP or use symmetric NAT need the relay. Check that `turn-service.json` is filled in and the relay option is on. |
| Private route never connects | The relay's username/password in `turn-service.json` changed, the free monthly allowance is used up (check the ExpressTURN account), or the network blocks port 3478. Turn Private route off to connect directly. |
