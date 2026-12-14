# Hosting Mind Sculptor Free & Always-On on Cloudflare Workers + Durable Objects (\$0/mo)

Mind Sculptor runs natively on **Cloudflare Workers Free Plan**:
- **Frontend:** Built React client (`packages/client/dist`) served via Workers Static Assets on the exact same origin.
- **Multiplayer & Drafts:** Live WebSocket rooms run inside a **SQLite-backed Durable Object** (`MindSculptorHub`) using Cloudflare's **WebSocket Hibernation API** — no 15-minute shutdowns, zero cold-start disconnects, and active rooms persist cleanly across hibernation.
- **No credit card required** to create a free Cloudflare account and deploy to `https://mind-sculptor.<your-subdomain>.workers.dev`.

---

## Step 1: Create a Free Cloudflare Account & Log In

1. Sign up free at [dash.cloudflare.com](https://dash.cloudflare.com/) (no card required for Workers Free).
2. In PowerShell inside this repo, log Wrangler into your Cloudflare account (opens your browser to authorize):

```powershell
cd C:\Users\bevie\Commander-Tabletop-Simulator
npx wrangler login
```

---

## Step 2: Deploy Mind Sculptor in 1 Command

```powershell
npm run deploy:cloudflare
```

That builds the production React client (`packages/client/dist`) and deploys both the Static Assets and the `MindSculptorHub` Durable Object to Cloudflare's global edge!

Wrangler prints your live URL, e.g.:
```
https://mind-sculptor.<your-subdomain>.workers.dev
```
Open that URL in your browser — WebSockets (`wss://`) and shareable room invite links (`?room=RM_...`) auto-connect automatically!

---

## Step 3 (Optional): Attach Your Custom Domain

1. In the **Cloudflare Dashboard**, go to **Workers & Pages → mind-sculptor → Settings → Domains & Routes**.
2. Click **Add → Custom Domain** and enter your domain or subdomain (e.g. `play.yourdomain.com`).
3. Cloudflare automatically configures DNS and free SSL/TLS + `wss://` WebSockets in seconds.

---

## Local Testing with Wrangler (Optional)

You can also test the Cloudflare Worker + Durable Object locally before deploying:

```powershell
npm run dev:cloudflare
```

## Updating Later

Whenever you make changes, just re-run:

```powershell
npm run deploy:cloudflare
```
