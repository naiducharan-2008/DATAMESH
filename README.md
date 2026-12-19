# DATA MESH

DATA MESH is a local, disk-backed simulator for a four-node distributed object-storage cluster. Its web dashboard lets you upload and download objects, simulate node outages, inspect replica placement, verify SHA-256 integrity, and repair corrupted or missing replicas.

## Current project status

- The frontend is served by the Express app and reads dashboard data from the backend.
- The backend simulates four storage nodes as directories under `data/nodes/`. Objects are copied to up to three nodes, and their checksums and replica locations are recorded in `data/metadata.json`.
- Node health is simulated in the app; storage capacity is a configured estimate, not a reading from physical disks.
- The dashboard refreshes periodically and can receive updates over WebSocket. Activity history is kept in memory and resets when the server restarts.
- Throughput and the initial availability display are estimates, not measured production telemetry.
- This project currently uses local files, not a MinIO cluster or a production distributed-storage service. Data written inside a container is persisted by the provided Compose volume.

Keep the `data/` directory if you want to retain uploaded objects and their metadata. It is generated at runtime and excluded from Git.

## Run locally

Requirements: Node.js 20 or newer.

```powershell
npm install
npm test
npm start
```

Open [http://localhost:3000](http://localhost:3000). The default server port is `3000`; set `PORT` to use another port.

## Run with Docker Compose

```powershell
docker compose up -d --build
```

The app is available at [http://localhost:3000](http://localhost:3000). Compose stores uploaded objects in the `data-mesh-data` named volume. To stop the app without removing its data:

```powershell
docker compose down
```

## Deploy the API to Render

GitHub Pages serves only the static dashboard. The live dashboard API and WebSocket
server can be deployed from this repository using the root `render.yaml` Blueprint.
In Render, create a Blueprint from `charannaidu14/DATAMESH` on the `main` branch.
The Blueprint uses a free web service in Singapore and allows browser API requests
from `https://charannaidu14.github.io`.

The dashboard is configured for the Blueprint service URL
`https://datamesh-api-charannaidu14.onrender.com`. If Render assigns a different
URL, update the `api-base-url` meta tag in `index.html` to `<service-url>/api`.
GitHub Pages will then call the Render API for dashboard data and WebSocket updates.
Local development continues to use the same-origin API.

Render's free service sleeps after inactivity and has ephemeral storage. Uploaded
objects and runtime changes are lost when the service restarts, redeploys, or spins
down. Persistent local storage requires a paid Render service with a persistent
disk mounted at `/opt/render/project/src/data`.

## Configuration

Copy `.env.example` to `.env` if you want to change the defaults.

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | HTTP and WebSocket server port |
| `HOST` | `0.0.0.0` | Server bind address |
| `NODE_ENV` | `development` | Node.js environment |
| `POLL_INTERVAL_MS` | `15000` | Dashboard broadcast interval for connected WebSocket clients |
| `CORS_ORIGINS` | *(empty)* | Comma-separated browser origins allowed to call the API and WebSocket |

Uploads are limited to 100 MB per file.

## Implemented features

- Four logical storage nodes with health toggles and a two-node quorum indicator.
- Object upload, listing, download, and deletion.
- Up to three local file replicas per object, with SHA-256 and MD5 metadata.
- Replica verification and repair from a healthy copy.
- Simulated corruption for testing, activity history, periodic dashboard refresh, and WebSocket updates.

## HTTP API

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/health` | API and simulated cluster health |
| `GET` | `/api/dashboard` | Dashboard metrics, nodes, objects, recovery, integrity, and activity |
| `GET` | `/api/nodes` | List the four nodes |
| `POST` | `/api/nodes/:id/toggle` | Simulate taking a node offline or restoring it |
| `POST` | `/api/nodes/repair` | Repair and rebalance replicas |
| `POST` | `/api/objects/upload` | Upload a multipart form file using the `file` field |
| `GET` | `/api/objects` | List stored objects |
| `GET` | `/api/objects/:name/download` | Download an object |
| `DELETE` | `/api/objects/:name` | Delete an object and its replicas |
| `POST` | `/api/objects/:name/corrupt` | Simulate corruption for testing |
| `POST` | `/api/integrity/verify` | Verify stored replicas against SHA-256 |
| `POST` | `/api/integrity/repair` | Repair replicas and run verification |
| `WS` | `/ws` | Receive dashboard updates |

## Project layout

```text
.
├── src/
│   ├── config/
│   ├── middleware/
│   ├── routes/
│   ├── services/
│   ├── utils/
│   ├── app.js
│   └── server.js
├── test/
├── data/                 # Runtime object replicas and metadata; do not delete to keep data
├── app.js                # Browser dashboard client
├── index.html
├── style.css
├── Dockerfile
└── docker-compose.yml
```
