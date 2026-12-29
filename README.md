# FYP monorepo

The repository root is the entry point for the containerized application:

```text
frontend (Next.js :3002) -> api (Express :5000) -> mongo (:27017)
                                      |
                                backup volume
```

The frontend, API, and database run as separate services in one Docker Compose
project. MongoDB data and API backups are persisted in named Docker volumes.
The existing Hyperledger Fabric network remains in
`blockchain/hyperledger/network` and has its own Compose file and setup scripts.
The API joins the Fabric network and mounts the local wallet read-only, so
blockchain calls work when that network and wallet have been initialized.

## Run the application

Requirements: Docker Desktop with Docker Compose v2.

From this directory, create a local environment file and set unique values for
`JWT_SECRET` and `INGEST_API_KEY`:

```powershell
Copy-Item .env.example .env
```

Then build and start the application:

```powershell
docker compose up --build -d
```

Open the frontend at <http://localhost:3002>. The frontend listens on port
`3002` both on the host and inside the container; configure the Dokploy domain
to route to the frontend service on port `3002`. The API health check is at
<http://localhost:5000/api/health>. MongoDB is available on
localhost port 27017 for local development tools; application containers use
the internal `mongo:27017` address. The API is configured to use the bundled
MongoDB service; remove any platform-level `MONGODB_URI` override that points
to `localhost` or another unreachable hostname.

Initialize the Fabric network and wallet as described in
`blockchain/README.md`. Start it from `blockchain/hyperledger/network` after
the root Compose project has created its shared `network_usod` network.

Useful commands:

```powershell
docker compose logs -f
docker compose down
```

## Refresh seeded users once

The `seed-users` service is opt-in and does not run during a normal deployment.
After deploying the Compose change, back up the `usod` database first, then run
this command from the repository root on the server:

```powershell
docker compose --profile seed run --build --rm seed-users
```

This deletes and recreates every document in the `users` collection using the
accounts defined in `backend/src/scripts/seedUsers.js`. It does not refresh
other collections. Do not run it again unless you intend to reset all users.

`docker compose down` preserves named database and backup volumes. To remove
those persisted data volumes as well, run `docker compose down --volumes`.

The frontend sends API requests through its own `/api` route, which Next.js
forwards to the API service over the Compose network. This avoids exposing a
container-only address or using the visitor's `localhost` as the API host.

## Hyperledger Fabric

The Fabric network is managed separately because it uses the existing network
configuration, generated crypto material, persistent ledger volumes, and
chaincode deployment scripts. Follow `blockchain/README.md` to initialize and
run it. Do not copy wallet keys or generated crypto material into application
images.
