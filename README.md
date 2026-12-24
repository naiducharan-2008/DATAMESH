# DATA MESH

DATA MESH is a full-stack distributed object storage and admin-controlled file approval platform built on Node.js, Express, WebSockets, and a disk-backed 4-node virtual storage cluster.

## Key Features

- **Mandatory Authentication Gate**: Visitors must register or log in before accessing any dashboard. No guest access is permitted.
- **Role-Based Access Control (Backend-Enforced)**:
  - **Regular User**: Sign up, log in, upload files privately, track Pending/Approved/Declined uploads, view decline reasons, browse and download administrator-approved Shared Files, view personal notifications and profile. Cannot delete, corrupt, overwrite, manage nodes, view other users, or access admin endpoints.
  - **Administrator**: Single authorized account configured strictly through private backend environment variables (`ADMIN_USERNAME` and `ADMIN_PASSWORD`). Separate **Admin Portal** login tab with full access to user records, login activity, upload approval queue (with safe preview & optional decline reason), notifications with inline Accept/Decline actions, storage nodes, fault simulation, SHA-256 integrity checks/auto-repair, delete/corrupt controls, activity history, and persisted settings.
- **Private Upload & Approval Workflow**:
  - Regular user uploads are stored privately under `data/private/uploads/` with status `pending`.
  - Files are replicated across the distributed storage nodes and visible in **Shared Files** only after the administrator approves them.
- **Persistent Backend Storage (`data/database.json`)**:
  - Atomic JSON writes storing user accounts (`scrypt`-hashed passwords), hashed session tokens, login/registration activity, upload requests, approval decisions, notifications, persistent audit activity logs, and settings.
- **Security Hardening**:
  - Explicit static file allowlist prevents HTTP access to `.env`, `data/`, `src/`, `test/`, or private uploads.
  - Authenticated, role-scoped WebSocket updates (admin telemetry is never broadcast to regular users).
  - Safe file preview headers (`X-Content-Type-Options: nosniff`, sandboxed CSP for untrusted content).

## Configuration

Copy `.env.example` to `.env` (never commit `.env` to Git):

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | HTTP and WebSocket server port |
| `HOST` | `0.0.0.0` | Server bind address |
| `NODE_ENV` | `development` | Node.js environment |
| `POLL_INTERVAL_MS` | `15000` | Dashboard broadcast interval for connected admin WebSocket clients |
| `CORS_ORIGINS` | *(empty)* | Comma-separated allowed browser origins (e.g. `https://charannaidu14.github.io`) |
| `ADMIN_USERNAME` | *(required)* | Private administrator username (kept out of source code & Git) |
| `ADMIN_PASSWORD` | *(required)* | Private administrator password (hashed with `scrypt` on startup) |
| `SESSION_TTL_HOURS` | `24` | Session lifetime in hours |

> **GitHub Pages & Render Deployment Note**: GitHub Pages hosts only static frontend files (`index.html`, `style.css`, `app.js`). Real multi-user authentication, permanent user records, private upload storage, and approval workflows **require the Node.js backend**. On Render:
> 1. Set `ADMIN_USERNAME` and `ADMIN_PASSWORD` as private Environment Variables in Render (`sync: false` in `render.yaml`).
> 2. Render's **free tier has ephemeral storage** — `data/database.json`, `data/private/uploads/`, and `data/nodes/` are wiped on restart/redeploy/spin-down. For true cross-restart persistence in production, attach a **persistent disk** mounted at `/opt/render/project/src/data` (paid Render plan) or migrate `database.service.js` and file storage to managed services (e.g., PostgreSQL/Supabase + private S3/R2/Supabase Storage bucket).

## Run Locally

Requirements: Node.js 20 or newer.

```powershell
npm ci
npm test
npm start
```

Open [http://localhost:3000](http://localhost:3000).

- **User Access**: Use the **Create Account** or **Login** tab.
- **Administrator Access**: Switch to the **Admin Portal** tab and sign in with the credentials configured in your private `.env`.

## Run with Docker Compose

```powershell
docker compose up -d --build
```

Pass `ADMIN_USERNAME` and `ADMIN_PASSWORD` via environment/secrets so the container initializes the administrator account. Data persists in the `data-mesh-data` volume.

## HTTP API Summary

| Scope | Endpoints |
|---|---|
| Public | `GET /api/health`, `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/admin/login`, `POST /api/auth/logout` |
| Authenticated (`requireAuth`) | `GET /api/auth/me`, `GET /api/user/dashboard`, `GET /api/user/uploads`, `GET /api/user/uploads/:id`, `GET /api/user/shared-files`, `GET /api/user/notifications`, `GET /api/user/profile`, `GET /api/notifications`, `POST /api/notifications/:id/read`, `POST /api/notifications/read-all`, `POST /api/objects/upload`, `GET /api/objects`, `GET /api/objects/:name/download` |
| Admin Only (`requireAdmin`) | `GET /api/dashboard`, `GET /api/nodes`, `POST /api/nodes/:id/toggle`, `POST /api/nodes/repair`, `POST /api/integrity/verify`, `POST /api/integrity/repair`, `DELETE /api/objects/:name`, `POST /api/objects/:name/corrupt`, `GET /api/admin/users`, `GET /api/admin/users/:id`, `PATCH /api/admin/users/:id/status`, `GET /api/admin/login-activity`, `GET /api/admin/requests`, `GET /api/admin/requests/:id`, `GET /api/admin/requests/:id/preview`, `GET /api/admin/requests/:id/download`, `POST /api/admin/requests/:id/approve`, `POST /api/admin/requests/:id/decline`, `GET /api/admin/notifications`, `GET /api/admin/activity`, `GET /api/admin/settings`, `PATCH /api/admin/settings` |
