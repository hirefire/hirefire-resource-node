# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Push-based metric collection: web, CPU, and job metrics are pushed to HireFire (`data.hirefire.io`) instead of answering inbound HTTP polls.
- Automatic sampling for worker libraries configured in the HireFire UI without requiring a `config.dyno` sampler.
- Automatic Request Queue Time and CPU Activity collection without `config.dyno("web")`, plus `HIREFIRE_SERVICE_NAME` to override the detected process name.
- Worker-thread metric dispatch so Request Queue Time and CPU keep reporting while requests block the event loop, with `HIREFIRE_DISPATCH_THREAD=false` or `config.dispatchThread = false` to send from the event loop instead.
- `HireFire.boot()` and `HireFire.reset()`, plus `config.token` to set the token in code (1.x read only `HIREFIRE_TOKEN`).
- Classic Bull (`hirefire-resource/macro/bull`) and pg-boss 10 to 12 (`hirefire-resource/macro/pg-boss` and `hirefire-resource/macro/pg_boss`) adapters. On Heroku, Bull skips TLS certificate verification for `rediss://` URLs unless `connectionOptions.tls` is set, and pg-boss skips SSL certificate verification unless `connectionOptions.ssl`, `PGSSLMODE`, or a URL `ssl*` parameter is set.
- `jobQueueWorking` and `skipWorking: true` on `jobQueueSize` across BullMQ, Bull, and pg-boss, plus custom Redis `prefix` on BullMQ and Bull.
- Environment variables for worker sampling: `HIREFIRE_BULLMQ_URL` and `HIREFIRE_BULL_URL` (UI-configured samples only), plus `HIREFIRE_BULLMQ_PREFIX`, `HIREFIRE_BULL_PREFIX`, `HIREFIRE_PG_BOSS_URL`, and `HIREFIRE_PG_BOSS_SCHEMA` (both UI-configured and direct macro calls).
- Support for Node.js 22, 24, and 26, Express 5, Fastify 5, Koa 3, Nest 11 and 12, Next.js 15.5+ and 16, BullMQ 5 and 6 on Redis, and `BigInt` return values from `config.dyno` samplers.
- TypeScript declarations (`.d.ts`) and public subpath exports (`hirefire-resource/configuration`, `hirefire-resource/errors`, `hirefire-resource/macro/bull`, `hirefire-resource/macro/pg-boss`, and `hirefire-resource/macro/pg_boss`).

### Changed

- Breaking: Metrics are sent over HTTPS to `data.hirefire.io` from every web and worker process that collects them (1.x sent request queue time to `logdrain.hirefire.io` and answered inbound polls). Apps with restricted outbound traffic must allow `data.hirefire.io`.
- Breaking: `HireFire.configure` callbacks must be synchronous, and `config.dyno` samplers run on a timer in one process at a time (including workers), must return a non-negative number, `BigInt`, or plain numeric string, and allow only one sampler per case-insensitive dyno name (duplicates throw `DuplicateDynoError`).
- Breaking: Request queue times above 60 seconds are clamped to 60 seconds instead of passing through uncapped.
- Breaking: `bull`, `bullmq`, `ioredis`, `next`, `pg`, and `pg-boss` are declared as optional peer dependencies (`bull >=4`, `bullmq >=4`, `ioredis >=4`, `next >=15.5`, `pg >=8`, `pg-boss >=10`). BullMQ and Bull samples use the app's `ioredis` package.
- Breaking: Next.js support starts at 15.5 on the Node.js middleware runtime (not Edge).
- Breaking: Requests to HireFire always verify TLS certificates even when `NODE_TLS_REJECT_UNAUTHORIZED=0` is set (custom-CA proxies must trust the CA via `NODE_EXTRA_CA_CERTS`).
- Breaking: BullMQ `jobQueueSize` excludes waiting jobs in paused queues while keeping running jobs, rejects when no matching queue exists in Redis (1.x returned `0`), and rejects with `SampleIncompleteError` if listing all queues exceeds 2 seconds.
- On Heroku, BullMQ skips TLS certificate verification for `rediss://` URLs unless `connectionOptions.tls` is set.
- Validation errors use `MissingSamplerError`, `DuplicateDynoError`, and `TypeError` for invalid process names or samplers (replacing 1.x `MissingDynoFnError` and `InvalidDynoNameError`).

### Deprecated

- Bare `config.dyno("web")` without a sampler is deprecated and does nothing, since Request Queue Time is sampled automatically from HTTP traffic.

### Removed

- Polling endpoints `GET /hirefire/:token/info` and `GET /hirefire`.
- Support for Node.js 16 to 19 (`engines.node` is now `>=20`).
- Runtime dependency `async-mutex` (zero runtime dependencies).

### Fixed

- The Fastify plugin works without installing `fastify-plugin`.
- Duplicate middleware instances measure each request once.
- HTTP requests to HireFire time out within 5 seconds even when DNS never resolves.
- BullMQ `jobQueueSize` includes prioritized jobs, uses Redis `SCAN` instead of `KEYS` when sampling all queues, sets 5-second Redis connect and command timeouts, and honors a passed `ioredis` client `connection`.
- Whitespace-only Redis URL environment variables are treated as unset, and surrounding whitespace is trimmed.

## [1.2.0] - 2026-02-03

### Added

- Add support for [Next.js](https://nextjs.org).

## [1.1.1] - 2025-05-06

### Added

- Add `connectionOptions` to BullMQ `jobQueueSize`.

## [1.1.0] - 2024-04-21

### Added

- Add support for [Fastify](https://fastify.dev).

## [1.0.1] - 2024-03-13

### Added

- Add support for dashes in `Worker` names to match the Procfile process naming format. `Worker` is implicitly used when configuring HireFire using the `Configuration#dyno` method.

## [1.0.0] - 2024-01-24

### Added

- Initial release.
