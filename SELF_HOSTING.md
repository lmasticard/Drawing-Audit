# Self-Hosting Guide (External Users)

This guide covers deploying **Drawing Audit** on your own server or cloud platform for external users, with built-in access control, rate limiting, concurrency protection, and optional Google Drive sync.

---

## 1. Prerequisites

- **Docker & Docker Compose** (recommended), **or** **Node.js 22+**
- A server-side **Gemini API key** (`GEMINI_API_KEY`) configured in your host's environment or secret manager
- An HTTPS reverse proxy (Caddy, Nginx, Cloudflare, or managed HTTPS on Cloud Run / Railway / Render / Fly.io)

> **Security & Billing Note:** `GEMINI_API_KEY` is read exclusively on the server (`server.ts`) and is never sent to browsers. Before opening a self-hosted instance to external users, set `APP_ACCESS_CODE`, configure rate limits below, and set billing budget alerts / API quotas in your Google Cloud Console.

---

## 2. Quick Start with Docker Compose (VPS / Coolify / On-Prem)

1. **Copy the environment template:**
   ```bash
   cp .env.example .env
   ```

2. **Edit `.env`** with your server configuration:
   ```env
   GEMINI_API_KEY=your_server_key
   GEMINI_MODEL=gemini-4-hydrogen
   PORT=3000

   # Protect external access with a shared workspace passcode (recommended)
   APP_ACCESS_CODE=choose-a-strong-passcode

   # Protect quota & server memory
   AUDIT_RATE_LIMIT_MAX=20
   AUDIT_RATE_LIMIT_WINDOW_MS=900000
   MAX_CONCURRENT_AUDITS=4
   TRUST_PROXY=1

   # Hide personal Google Drive integration for external visitors
   VITE_ENABLE_GOOGLE_DRIVE=false
   ```

3. **Build and launch:**
   ```bash
   docker compose up -d --build
   ```

4. **Verify health:**
   ```bash
   curl http://localhost:3000/api/health
   ```

---

## 3. Deploying to Managed Cloud Platforms

### Google Cloud Run

```bash
gcloud run deploy drawing-audit \
  --source . \
  --region us-central1 \
  --port 3000 \
  --memory 1Gi \
  --timeout 300 \
  --set-env-vars "NODE_ENV=production,TRUST_PROXY=1,AUDIT_RATE_LIMIT_MAX=20,MAX_CONCURRENT_AUDITS=4" \
  --set-secrets "GEMINI_API_KEY=gemini-api-key:latest,APP_ACCESS_CODE=drawing-audit-passcode:latest"
```

### Railway / Render / Fly.io

1. Connect your exported Git repository — the platform detects the root `Dockerfile` automatically.
2. Add environment variables in the platform's Secrets / Environment tab:
   - `GEMINI_API_KEY` (required)
   - `APP_ACCESS_CODE` (recommended for external access control)
   - `TRUST_PROXY=1`
   - `AUDIT_RATE_LIMIT_MAX=20`
   - `MAX_CONCURRENT_AUDITS=4`
   - `ALLOWED_ORIGINS=https://your-domain.com`
3. Point health checks to `GET /api/health` on port `3000`.

---

## 4. Running Directly with Node.js 22+ (Without Docker)

```bash
npm ci
VITE_ENABLE_GOOGLE_DRIVE=false npm run build
NODE_ENV=production npm start
```

> Make sure your reverse proxy (Caddy or Nginx) allows request bodies up to `50m` (`client_max_body_size 50m;` in Nginx) so large multi-sheet engineering drawing PDFs upload cleanly to `POST /api/audit`.

### Example Caddyfile (Automatic HTTPS)

```caddyfile
audit.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

### Example Nginx Server Block

```nginx
server {
    listen 443 ssl http2;
    server_name audit.example.com;

    client_max_body_size 50m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 300s;
    }
}
```

---

## 5. Built-In Protections for External Users

| Protection | Environment Variable(s) | Default | Behavior |
|---|---|---|---|
| **Workspace Passcode Gate** | `APP_ACCESS_CODE` | *(disabled)* | When set, visitors must enter the passcode before auditing. Verified server-side in constant time with brute-force throttling; issues a 12-hour HMAC-signed Bearer token held strictly in browser memory. |
| **Per-IP Audit Rate Limit** | `AUDIT_RATE_LIMIT_MAX`, `AUDIT_RATE_LIMIT_WINDOW_MS` | `30` / `15 min` | Caps `POST /api/audit` requests per client IP and returns HTTP `429` with `Retry-After`. Set `TRUST_PROXY=1` behind a reverse proxy. |
| **Concurrency Cap** | `MAX_CONCURRENT_AUDITS` | `4` | Caps simultaneous Gemini drawing audits to prevent memory spikes and upstream throttling (returns HTTP `503`). |
| **Origin Allowlist** | `ALLOWED_ORIGINS` | *(same-origin)* | Restricts cross-origin `/api/*` requests to explicitly listed HTTPS origins. |
| **Optional Google Drive Sync** | `VITE_ENABLE_GOOGLE_DRIVE` | `false` in Docker | Hides Drive sign-in and personal folder links when set to `false`. Set to `true` and supply your own `VITE_FIREBASE_*` public web config to let external users sync to their own Drive folders. |
