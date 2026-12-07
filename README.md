# Mini Uber

A ride-booking simulator for comparing driving routes, estimating fares in INR and following a simulated ride from request to completion.

- Set pickup and destination by clicking the Leaflet map or entering coordinates. The default trip uses two points in Bengaluru.
- Compare OSRM route alternatives by travel time, distance and estimated fare.
- Book a signed route quote and track the assigned driver and ride status through Socket.IO.
- Ride state lives in PostgreSQL. Redis caches route results, and periodic HTTP reads recover updates missed during a socket interruption.

## Run locally

Use Node.js 24 LTS, npm and Docker Compose v2. From the repository root:

```sh
cp .env.example .env
docker compose up -d --wait
npm ci --prefix backend
npm ci --prefix frontend
```

Set `QUOTE_SECRET` in `.env` to a random value before starting the backend. Generate one with `openssl rand -hex 32`. The example PostgreSQL password is for local development.

In separate terminals:

```sh
npm --prefix backend run dev
npm --prefix frontend run dev
```

Open [the app](http://localhost:5173). Click **Compare routes**, select a route and click **Book selected route**. The backend runs on port 3000 and creates the ride table on startup. The simulation takes about 20–23 seconds with a healthy local server.

If the database or Redis is already installed, Compose is optional. Point the root `.env` at those services and use an existing PostgreSQL database. To change the backend address in the browser, set `VITE_API_URL` in `frontend/.env.local`. Set backend `FRONTEND_URL` to the exact browser origin. Stop the infrastructure with `docker compose down` to retain the database volume.

## Verify

```sh
npm --prefix backend test
RUN_INTEGRATION=1 npm --prefix backend test
npm --prefix frontend run lint
npm --prefix frontend run build
```

The integration test uses PostgreSQL and Redis from the configured environment. Run it against a development or disposable database. It injects a deterministic OSRM response. See the [technical guide](docs/architecture.md) for data flow, API contracts, failure behavior, verification details and limitations.

## Dependencies

| Component | Role |
| --- | --- |
| React and Vite | Rider workflow and frontend build |
| Leaflet and OpenStreetMap tiles | Interactive map, pins and route overlays |
| Node.js and Express | HTTP API, quote validation and simulation loop |
| OSRM | Driving geometry, distance and estimated time |
| PostgreSQL | Durable ride state and booking deduplication |
| Redis | Short-lived route cache |
| Socket.IO | Ride-specific status events |

The default OSRM endpoint and map tiles are public demo dependencies. The application has no accounts, payments or live driver GPS. The simulator is intended for local development and demonstration.
