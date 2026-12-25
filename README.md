# DATA MESH

DATA MESH is a full-stack distributed object storage and admin-controlled file approval platform built on Node.js, Express, WebSockets, and a disk-backed 4-node virtual storage cluster.

## Key Features

- **Mandatory Authentication Gate**: Visitors must register or log in before accessing any dashboard. No guest access is permitted.
- **Role-Based Access Control (Backend-Enforced)**:
  - **Regular User**: Sign up, log in, upload files privately, track Pending/Approved/Declined uploads, view decline reasons, browse and download administrator-approved Shared Files, view personal notifications and profile. Cannot delete, corrupt, overwrite, manage nodes, view other users, or access admin endpoints.
  - **Primary Super Admin**: Bootstrapped once from private backend environment variables (`ADMIN_USERNAME` and `ADMIN_PASSWORD`). Its username and scrypt password hash are not overwritten on later starts. Full control, including administrator management and permission assignment.
  - **Demonstration Admin**: The separate `Admin@123` account is bootstrapped from the private `ADMIN_PORTAL_PASSWORD` backend variable. Its scrypt hash is stored in the persistent database; it never becomes or overwrites the Founder Admin.
  - **Administrator**: Created only through authorized backend provisioning or the existing administrator-management and one-time invitation workflows. Administrators with `manage_administrators` can manage only their descendant accounts.
  - **Administrator Hierarchy**: The Founder Admin can view and manage every administrator. Lower-level administrators can create, edit, suspend, or remove accounts beneath them; removing an administrator revokes sessions immediately and reassigns direct reports to the removed administrator's manager.
  - **One-time Administrator Invitations**: Invitations expire after 24 hours, store only a token hash, and can be accepted once. Since no email provider is configured, administrators create a link to send manually.
- **Administrator Permissions**: `view_dashboard`, `manage_users`, `manage_uploads`, `manage_storage`, `view_activity`, `manage_settings`, and `manage_administrators` are enforced by backend route middleware. Administrators cannot grant permissions they do not hold or promote accounts to Founder/Super Admin.
- **Private Upload & Approval Workflow**:
  - Regular user uploads remain private with status `pending` until an administrator reviews them.
  - Files are replicated across the distributed storage nodes and visible in **Shared Files** only after the administrator approves them.
  - User and administrator dashboards read the same backend records; uploaded metadata and review decisions remain associated with the authenticated account across sessions.
- **Persistent Backend Storage**:
  - Set `DATABASE_URL` to use managed PostgreSQL. Account, hierarchy, permission, hashed session tokens, login-history, upload metadata, approval, notification, audit, and settings data are stored in the `datamesh_state` table. If the table is empty, the existing `data/database.json` is imported once.
  - Without `DATABASE_URL`, the app uses atomic JSON writes to `data/database.json` for local development and Docker-volume deployments.
- **Durable S3-Compatible File Storage**:
  - Configure the S3 environment variables below to store approved objects and private pending uploads in a private bucket. Authenticated downloads continue through the backend; the frontend never receives object-store credentials or public URLs.
  - On startup, existing object metadata and intact local replicas are copied to S3, as are existing pending/declined private uploads. Local source files are retained during migration. S3-backed object metadata is persisted with the database state.
  - With no S3 settings, local and Docker development continue to use the existing distributed filesystem storage. Production uploads fail with HTTP 503 until persistent S3-compatible file storage is configured; Render's free filesystem is ephemeral.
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
| `CORS_ORIGINS` | *(empty)* | Comma-separated allowed browser origins (e.g. `https://naiducharan-2008.github.io`) |
| `ADMIN_USERNAME` | *(required for first bootstrap)* | Private primary Super Admin username; used only when no primary account exists |
| `ADMIN_PASSWORD` | *(required for first bootstrap)* | Private primary Super Admin password; hashed with `scrypt` only when first created |
| `ADMIN_PORTAL_PASSWORD` | *(required for first Demonstration Admin bootstrap)* | Set privately to the demonstration account password; hashed with `scrypt` and never used to change the Founder Admin |
| `SESSION_TTL_HOURS` | `24` | Session lifetime in hours |
| `DATABASE_URL` | *(optional locally; required for durable Render account/history state)* | Private PostgreSQL connection string |
| `S3_BUCKET` | *(required to enable S3 storage)* | Private bucket name |
| `S3_ACCESS_KEY_ID` | *(required to enable S3 storage)* | Backend-only S3 access key |
| `S3_SECRET_ACCESS_KEY` | *(required to enable S3 storage)* | Backend-only S3 secret key |
| `S3_ENDPOINT` | *(optional for AWS S3)* | S3-compatible provider endpoint URL |
| `S3_REGION` | `us-east-1` | S3 region configured by the provider |
| `S3_FORCE_PATH_STYLE` | endpoint-dependent | Set to `true` for providers that require path-style bucket addressing |
| `S3_PREFIX` | `data-mesh` | Key prefix used for DATA MESH objects |

> **GitHub Pages & Render Deployment Note**: GitHub Pages hosts only static frontend files (`index.html`, `style.css`, `app.js`). Real multi-user authentication, permanent user records, private upload storage, and approval workflows **require the Node.js backend**. On Render:
> 1. Set `ADMIN_USERNAME` and `ADMIN_PASSWORD` as private Environment Variables in Render (`sync: false` in `render.yaml`) before the first backend start. Set `ADMIN_PORTAL_PASSWORD` privately to the supplied Demonstration Admin password. The separate `Admin@123` record is bootstrapped or updated from this secret; only its scrypt hash is stored. The Founder Admin credentials are never changed by this process. For local development, set `ADMIN_PORTAL_PASSWORD` only in the ignored `.env` file.
> 2. The Render Blueprint creates a private PostgreSQL database and injects its connection string into `DATABASE_URL`. The free database expires 30 days after creation; upgrade it or export its data before expiration. After the 14-day recovery period, Render deletes the database and its data.
> 3. A newly created database starts empty. `data/` is excluded from Git, so the existing local `data/database.json` is not included in a normal deployment and will not be imported automatically. Migrate local state separately if it is needed in Render.
> 4. Create a private bucket with the S3-compatible provider and set `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_REGION`, and (if required) `S3_ENDPOINT` as backend environment variables. Never add keys to frontend files or GitHub.
> 5. Render's free filesystem is ephemeral; uploaded file bytes and storage-node files require S3-compatible storage for cross-restart availability. Existing local files are migrated only when they are present and readable at first S3 startup.

## Run Locally

Requirements: Node.js 20 or newer.

```powershell
npm ci
npm test
npm start
```

Open [http://localhost:3000](http://localhost:3000).

- **User Demo Access**: Create a demo account with a name, email, and password, then use those credentials to sign in. Accounts and uploads are stored in the shared backend.
- **Administrator Demo Access**: Select **Admin Login**, use the configured Portal Admin username (`Admin@123`), and enter the password configured privately as `ADMIN_PORTAL_PASSWORD`.

### Shared Hackathon Demo Mode

Demo mode uses the real backend authentication and role-protected APIs. User registration creates a regular database account with an scrypt password hash; the separate Portal Admin is bootstrapped from its private environment variable. Login sessions are persisted in the configured database and issued using HttpOnly cookies. The frontend does not persist passwords or session tokens in browser storage, and administrators cannot view user passwords or session tokens.

Pending uploads, their metadata, login activity, and approval decisions are shared between users and administrators through the backend database. Private file bytes require the configured S3-compatible storage in production so they survive Render restarts. This repository does not contain an Auth0 integration.

## Run with Docker Compose

```powershell
docker compose up -d --build
```

Pass `ADMIN_USERNAME`, `ADMIN_PASSWORD`, and `ADMIN_PORTAL_PASSWORD` via environment/secrets so the container initializes the Founder Admin and separate Demonstration Admin accounts. Without S3 settings, local file data persists in the `data-mesh-data` volume; S3 settings can optionally be used for durable object storage during development.

## HTTP API Summary

| Scope | Endpoints |
|---|---|
| Public | `GET /api/health`, `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/admin/login`, `POST /api/auth/admin/invitations/accept`, `POST /api/auth/logout` |
| Authenticated (`requireAuth`) | `GET /api/auth/me`, `GET /api/user/dashboard`, `GET /api/user/uploads`, `GET /api/user/uploads/:id`, `GET /api/user/shared-files`, `GET /api/user/notifications`, `GET /api/user/profile`, `GET /api/notifications`, `POST /api/notifications/:id/read`, `POST /api/notifications/read-all`, `POST /api/objects/upload`, `GET /api/objects`, `GET /api/objects/:name/download` |
| Permission-protected admin | Dashboard, user, upload, storage, activity, settings, and descendant administrator APIs require their matching permission. `GET /api/admin/administrators`, `POST /api/admin/administrators`, `POST /api/admin/administrators/invitations`, `DELETE /api/admin/administrators/:id`, `DELETE /api/admin/administrators/invitations/:id`, and `PATCH /api/admin/administrators/:id` require `manage_administrators`. Only the Founder Admin can use `PATCH /api/admin/administrators/credentials`. |
