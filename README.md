# VoyaGo Ride Service

[![CI](https://github.com/rezinsaleem/VoyaGo-Ride-Service/actions/workflows/ci.yml/badge.svg)](https://github.com/rezinsaleem/VoyaGo-Ride-Service/actions/workflows/ci.yml)

Ride publishing (with overlap checks against the driver's other rides), geo search on 2dsphere indexes, seat booking that stays correct under concurrent payments, refunds when a ride is full, and a retry-safe wallet ledger for passengers, drivers and the platform fee.

It is a gRPC service (contract in [`proto/`](proto/)) that the
[API Gateway](https://github.com/rezinsaleem/VoyaGo-ApiGateway) calls. Architecture, the
full stack and the roadmap are documented in
[VoyaGo-Infra](https://github.com/rezinsaleem/VoyaGo-Infra).

## Run locally

Needs: MongoDB.

```bash
cp .env.example .env   # see comments in the file
npm install
npm run dev            # gRPC on 0.0.0.0:50003
```

| Script                                  | What it does                                |
| --------------------------------------- | ------------------------------------------- |
| `npm run dev`                           | Watch mode with tsx                         |
| `npm run build` / `npm start`           | Compile to `dist/` / run the compiled build |
| `npm run typecheck` · `lint` · `format` | Type check, ESLint, Prettier                |
| `npm test`                              | Vitest suite (see below)                    |

The service validates its environment at startup and exits with a list of anything that is
missing or invalid.

## Tests

```bash
MONGO_TEST_URL=mongodb://localhost:27017 npm test
```

Integration tests use a real MongoDB (their own database). Covers geo search (radius, day and status filters, legacy backfill), the last-seat race with 10 concurrent bookings, replayed payments, driver-only cancel and the idempotent wallet ledger under concurrent replays.

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs type check, lint, format check,
tests against MongoDB service containers, build and a Docker image build on every push and pull request.
