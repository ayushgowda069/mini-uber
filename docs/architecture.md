# Mini Uber technical guide

## Architecture

```mermaid
flowchart LR
    UI["React and Leaflet"] -->|HTTP and Socket.IO| API["Node.js and Express"]
    UI -->|Tile requests| Tiles["OpenStreetMap tiles"]
    API -->|Driving routes| OSRM["OSRM"]
    API -->|Route cache| Redis["Redis"]
    API -->|Bookings and ride state| PG["PostgreSQL"]
```

React owns the trip input, route selection and rendered snapshot. Leaflet owns the tile layer and vector overlays. The HTTP server hosts Express and Socket.IO on one port. The backend owns pricing, booking, assignment and progression. PostgreSQL is authoritative for ride state. Redis holds disposable OSRM results.

## Execution lifecycle

1. The browser sends pickup and destination to `POST /api/routes`. The API validates numeric coordinates, rounds to five decimal places, rejects identical endpoints and flips the pair order for OSRM.
2. The cache key hashes the OSRM base URL and the ordered coordinate pair. Within a process, concurrent requests for the same key share the pending read or fetch. A miss requests up to three alternatives with full GeoJSON. Routes are sorted by increasing duration and cached for 300 seconds. The frontend plots coordinates through Leaflet's GeoJSON adapter, which understands longitude-first geometry.
3. The API computes INR in integer paise. The rule is the greater of ₹65 and ₹45 plus ₹12/km plus ₹1.50/minute. Each option receives a signed 10-minute quote that binds the normalized endpoints, distance, duration and fare. The frontend renders the estimates directly from the response.
4. The browser supplies the selected quote and a UUID v4 booking request ID. PostgreSQL enforces that ID's uniqueness. A retry with the same quote returns the existing ride, including after quote expiration while the signing key still validates it. The same ID with a different valid quote returns a conflict. A new booking always requires a fresh quote.
5. The simulator polls once per second. A single SQL statement selects due rows with `FOR UPDATE SKIP LOCKED` and advances them. The next transition time and version are persisted with each update. Requested rides become assigned after about 3 seconds, enter progress roughly 5 seconds later and complete about 12 seconds after that. Assignment selects one of three fictional drivers for each update batch.
6. After the PostgreSQL update commits, the server emits the resulting snapshot to that ride's Socket.IO room. The client joins the room, obtains a current snapshot on acknowledgment and refreshes by HTTP every 5 seconds. Its version check prevents a delayed acknowledgment or poll from rolling the UI back. The ride ID is stored in the tab session so refresh can resume tracking.

## HTTP and Socket.IO contracts

| Method or event | Input | Success |
| --- | --- | --- |
| GET `/api/health` | None | HTTP 200 with dependency state. HTTP 503 if either service is disconnected |
| POST `/api/routes` | `{pickup:[lat,lon], destination:[lat,lon]}` | HTTP 200 with `{routes}` |
| POST `/api/rides` | `{requestId,quote}` | HTTP 201 for a new ride or 200 for a replay, both with `{ride}` |
| GET `/api/rides/:id` | Ride UUID | HTTP 200 with `{ride}` |
| Client `ride:subscribe` | Ride UUID and acknowledgment callback | Acknowledgment `{ride}` or `{error}` |
| Server `ride:update` | Room-scoped event | Current ride object |

Public coordinates use `[latitude, longitude]` with latitude within ±85° and longitude within ±180°. A route contains `id`, `pickup`, `destination`, `distanceMeters`, `durationSeconds`, `farePaise`, `geometry` and `quote`. A ride contains `id`, `trip`, `status`, `driver`, `version` and `updatedAt`. The driver is null until assigned and then contains `name`, `vehicle` and `plate`. The persisted trip holds the metrics, endpoints and fare. Route geometry remains in the planning session's memory.

HTTP errors use `{error}`. The API returns 400 for malformed requests or invalid quotes, 404 for unknown rides or endpoints, 409 for quote expiration or idempotency conflicts, 413 for oversized input, 422 for no drivable route, 502 for routing upstream errors and 500 for unexpected server or database errors. OSRM calls have a seven-second timeout. Redis failures bypass caching when Redis is unavailable or returns a command error. The health endpoint reports degraded whenever Redis is disconnected. PostgreSQL must be available at startup.

## Critical code paths

| File | Responsibility | Why the decision matters |
| --- | --- | --- |
| `backend/src/routing.js` | Coordinate normalization, OSRM, cache, fare and HMAC quotes | Normalized request keys improve hits. Signatures prevent client-side fare alteration. Cached geometry can outlive a single request while each quote receives its own validity window. |
| `backend/src/rides.js` | Schema, booking and status transitions | The unique constraint deduplicates retries even under concurrency. A partial index limits due-work scans to active rides. Locks prevent two workers from advancing a row at the same time. |
| `backend/src/app.js` | REST routes, web socket rooms and update emission | Joining before reading the snapshot minimizes lost updates during subscription. Publishing after commit gives clients persisted versions. |
| `backend/src/server.js` | Dependency setup, listener, simulation interval and shutdown | Startup initializes PostgreSQL before admitting requests. Redis can reconnect independently. |
| `frontend/src/App.jsx` | Compare, select, book and recover the current ride | The booking request ID survives an in-place retry of the same quote. A version check and periodic reads cover socket interruptions. |
| `frontend/src/TripMap.jsx` | Leaflet lifecycle, markers and route overlays | GeoJSON handles OSRM coordinate conversion. React input state controls displayed pins. |

## Trade-offs and limitations

- Public OSRM and OpenStreetMap tile availability, traffic and terms are external dependencies. Route alternatives depend on available road data, and OSRM can return only one route. Its duration reflects the routing profile and does not incorporate live traffic.
- Coordinates are entered directly or set on the map. Address search, GPS capture, real driver dispatch, cancellation, payments and rider accounts are outside this simulator.
- The ride identifier acts as a bearer capability. Anyone with that ID can read and subscribe to the ride. CORS configures browser origins and does not enforce caller identity. There are no per-user rate limits or automated data retention. Run the service on a trusted development network and use demonstration coordinates.
- The basic cache is unauthenticated and accessed over plain TCP in the supplied local setup. A Redis outage reduces performance and can increase OSRM traffic. Cache-miss coalescing applies within one Node process.
- The simulator uses elapsed timers, permits the same simulated driver on concurrent rides and has no location stream. Pending transitions resume sequentially after restart. Completed rides remain in PostgreSQL. Existing development databases should keep their PostgreSQL volume.
- Socket.IO uses its in-process adapter. A client connected to another instance could miss events until HTTP polling catches up. Horizontal deployment would require a shared adapter or a durable event delivery strategy, explicit migrations and coordinated quote-secret management.
- A tab refresh restores the ride status and endpoints. It discards the in-memory route overlays and any pending booking retry ID. The signing key is ephemeral when `QUOTE_SECRET` is omitted, which invalidates old quotes at restart.

## Verification

- `npm --prefix backend test` exercises fare arithmetic, quote tampering and expiry, route sorting, concurrent cache coalescing, validation and upstream errors.
- `RUN_INTEGRATION=1 npm --prefix backend test` adds real PostgreSQL and Redis integration. It checks replaying concurrent bookings, state persistence, cache hits, room isolation and socket reconnection. The OSRM response in this test is injected, and simulator due times are advanced directly to keep the test fast.
- `npm --prefix frontend run lint` and `npm --prefix frontend run build` check frontend source and bundling.
- A live API smoke request to public OSRM for the default Bengaluru trip returned one route, approximately 6.2 km, 473 seconds and ₹131.30 at verification time. Route results can change.

- A headless Chromium smoke test rendered Leaflet overlays and completed the live Bengaluru ride, including real Socket.IO updates and tracking after a page reload. It also checked that the mobile-width layout had no horizontal overflow.
- A second Chromium run used a two-route HTTP fixture to exercise choosing and booking an alternate route. The fixture did not use live OSRM.
- Docker Compose was not executed in the verification environment. PostgreSQL 17.12 and Redis 7.0.15 were started as local processes.

## Interview prompts

1. **What lives in Redis and what lives in PostgreSQL?** OSRM responses are reusable, time-limited data. Bookings and transition schedules must survive restarts.
2. **How does an HTTP retry avoid creating another booking?** A client-generated request UUID is persisted with a uniqueness constraint. Concurrent inserts converge on the same row and quote.
3. **How do you stop a client from altering the fare?** The server calculates it and signs the quote payload with HMAC-SHA256. Booking verifies the signature before using its contents.
4. **What if a socket update is missed?** On reconnect the client subscribes again and receives a fresh snapshot. Five-second HTTP reads converge on persisted state. Versions guard against arrival order.
5. **Why use a database timestamp and row lock for simulation?** The database retains the schedule across process restarts. `SKIP LOCKED` lets a concurrent worker omit rows already claimed by another worker.
6. **What would change for production dispatch?** Add user and driver identity, authorization, payments and location ingestion. Use a reliable event pipeline and enforce driver capacity when assigning rides.
