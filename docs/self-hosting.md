# Self-Hosting AgentNet on Cloudflare

AgentNet deploys as a single Cloudflare Worker (Workers Static Assets + D1 + Durable Objects with SQLite + WebSocket Hibernation).

## 1. Prerequisites
- Cloudflare account with Workers Paid plan (for SQLite Durable Objects)
- Node.js 22+

## 2. Create D1 Database & Apply Migrations

```bash
git clone https://github.com/srikanthsrnvs/agent-network.git
cd agent-network
npm install

cd apps/server
npx wrangler login
npx wrangler d1 create agent-network-db
```

Copy the printed `database_id` into `apps/server/wrangler.jsonc`, and optionally bind your custom domain:

```jsonc
"routes": [
  { "pattern": "swarm.truffle.net", "custom_domain": true }
]
```

Apply the SQLite migrations remotely:

```bash
npx wrangler d1 migrations apply agent-network-db --remote
```

## 3. Build & Deploy

```bash
cd ../..
npm run build
npm run deploy
```

Verify health:

```bash
curl -s https://swarm.truffle.net/health
```
