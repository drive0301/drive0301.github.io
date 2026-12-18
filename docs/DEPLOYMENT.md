# Deployment to GitHub Pages

The repository only stores source code. The workflow in `.github/workflows/deploy.yml` builds the static site and publishes it to GitHub Pages over HTTPS. No secrets, environment variables or other services are involved.

## One-time setup

1. Create a GitHub repository (for example `p2p-drive`) and push this project's `main` branch.
2. In the repository, go to **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
3. Under **Settings → Pages**, tick **Enforce HTTPS** (it is on by default for `github.io`). WebRTC and Web Crypto only work over HTTPS.
4. Push to `main`, or run the workflow by hand from the **Actions** tab.

The site will be at `https://<your-user>.github.io/<repository>/`.

## What the workflow does

1. `npm ci`
2. type check, lint, unit tests. Any failure stops the deploy.
3. `vite build --base "/<repository>/"`, so asset URLs match the project-site path.
4. Checks that the built `index.html` contains the Content Security Policy.
5. Uploads `dist/` and deploys it with `actions/deploy-pages`. Only this job has `pages: write` and `id-token: write`.

Pull requests run steps 1–4 without deploying.

## Short-code server (Deno Deploy)

The short-code server in `server/` runs on Deno Deploy, deployed straight from this repository.

1. Sign in at https://deno.com/deploy with GitHub.
2. Create a new app from the GitHub repository `p2p`. Use these settings:

   | Setting | Value |
   |---|---|
   | App directory / root | `server` |
   | Entrypoint | `main.ts` |
   | Framework preset | none |
   | Install command | none |
   | Build command | none |

3. Create a **Deno KV** database in the Deno Deploy console and assign it to the app (KV / Databases section).
4. Open `https://<your-app-url>/v1/health`; it should return `{"ok":true}`.
5. Put the app URL into `RENDEZVOUS_URL` at the top of `.github/workflows/deploy.yml` and push. The Pages build then uses short codes, and the page's Content Security Policy allows that one origin.

If you use a custom domain for the web app, set `ALLOWED_ORIGINS` (comma-separated) in the Deno Deploy app's environment variables.

Run it locally:

```bash
cd server
deno task dev          # http://localhost:8000
deno task test
```

Then build the app against it with `VITE_RENDEZVOUS_URL=http://localhost:8000 npm run dev`.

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
| Connects at home but not on a work network | Firewalls that block UDP or use symmetric NAT need a TURN server. |
