# Deploying Scrabble on Cloudflare Workers (Free Plan)

This project is configured for **Cloudflare Workers + Static Assets + SQLite-backed Durable Objects** (`ScrabbleHub`), which runs on the Cloudflare Workers Free plan with zero local CLI install required.

## Browser-Only Deploy (GitHub + Cloudflare Workers Builds)

1. **Create a GitHub repository** (private or public) and upload the unzipped files from this folder.
2. Open the **Cloudflare Dashboard** → **Workers & Pages** → **Create** → **Import a repository**.
3. Select your GitHub repository and configure the build settings:
   - **Build command:** `npm run build`
   - **Deploy command:** `npx wrangler deploy`
4. Click **Save and Deploy**.

Cloudflare Workers Builds will install dependencies, build the React frontend (`dist/`), compile the compact binary ENABLE1 DAWG (`dist/data/dictionaries/enable1.dawg.bin`) and sharded WordNet/CMUdict lookup files (`dist/data/lookup/shards/*.json`), and deploy the Worker + Durable Object automatically.

## Updating an existing deployment

Replace the files in your repository with these and push. The Worker name and Durable Object are unchanged, so saved rooms, house words and imported dictionaries carry over (older imports are converted on first use). Keep the repository **private**: it contains the Collins word list.

## CLI Deploy (Optional)

```bash
npm install
npm run deploy
```

## Architecture Notes

- **WebSockets & Game State:** Handled by `ScrabbleHub` (`worker/scrabbleHub.js`) using Cloudflare Durable Objects with SQLite storage (`new_sqlite_classes`), WebSocket Hibernation API, and Alarms API for timers and bot turns. Active games, house words, and host-imported dictionaries persist across hibernation and redeploys.
- **Dictionaries & Word Lookup:** `scripts/build-cloudflare-assets.mjs` compiles `data/dictionaries/*.txt` into flat `Uint32Array` DAWGs (~0.7–1.1 MB) and shards `data/lookup/lookup.json.gz` into 2-letter static JSON files served via `env.ASSETS`, keeping Worker memory and CPU usage minimal.
- **QR Codes & Links:** `/api/qr` renders SVG QR codes directly in the Worker, and join/mirror links automatically use `https://`.
