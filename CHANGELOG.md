# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Push-based job queue metrics: apps send them to HireFire (`data.hirefire.io`) instead of answering inbound HTTP polls (1.x pushed only request queue time).
- Automatic sampling for worker libraries configured in the HireFire UI without requiring a `config.dyno` sampler.
- Automatic Request Queue Time and CPU Activity collection without `config.dyno("web")` (CPU Activity is a new metric), plus `HIREFIRE_SERVICE_NAME` to set or override the process name.
- `HireFire.boot()` and `HireFire.reset()`, plus `config.token` to set the token in code (1.x read only `HIREFIRE_TOKEN`).
- Classic Bull (`hirefire-resource/macro/bull`) and pg-boss 10 to 12 (`hirefire-resource/macro/pg-boss` and `hirefire-resource/macro/pg_boss`) adapters. On Heroku, Bull connects to `rediss://` URLs without TLS certificate verification unless `connectionOptions.tls` or `connection.tls` is set, and pg-boss connects over SSL without certificate verification when opening a pool from a URL unless `connectionOptions.ssl`, `PGSSLMODE`, or a URL `ssl*` parameter is set.
- `jobQueueWorking` and `skipWorking: true` on `jobQueueSize` across BullMQ, Bull, and pg-boss, plus custom Redis `prefix` on BullMQ and Bull.
- Environment variables for worker sampling: `HIREFIRE_BULLMQ_URL` and `HIREFIRE_BULL_URL` (UI-configured samples only), plus `HIREFIRE_BULLMQ_PREFIX`, `HIREFIRE_BULL_PREFIX`, `HIREFIRE_PG_BOSS_URL`, and `HIREFIRE_PG_BOSS_SCHEMA` (both UI-configured and direct macro calls).
- Official support for Node.js 22, 24, and 26, Express 5, Fastify 5, Koa 3, Nest 11 and 12, and BullMQ 5 and 6 on Redis (BullMQ 6 still requires `ioredis` for sampling).
- TypeScript declarations (`.d.ts`) and public subpath exports (`hirefire-resource/configuration` and `hirefire-resource/errors`, plus the new macro subpaths).
- Worker-thread metric dispatch so Request Queue Time and CPU keep reporting while requests block the event loop, with `HIREFIRE_DISPATCH_THREAD=false` or `config.dispatchThread = false` to send from the event loop instead.

### Changed

- Breaking: Metrics are sent over HTTPS to `data.hirefire.io` from every web and worker process that collects them (1.x sent request queue time to `logdrain.hirefire.io` and answered inbound polls). Apps with restricted outbound traffic must allow `data.hirefire.io`.
- Breaking: Every app needs its own `HIREFIRE_TOKEN`. Apps now send their job queue metrics themselves, so a staging app or local environment with the token of production can report its queues as those of production (1.x polled only the app's own domain).
- Breaking: Request Queue Time requires a resolved process name (such as from `DYNO` or `HIREFIRE_SERVICE_NAME`, at most 128 bytes) and drops samples without one, and Heroku `run` and `release` dynos no longer collect or send metrics (1.x reported Request Queue Time with only `HIREFIRE_TOKEN` and `config.dyno("web")`).
- Breaking: `HireFire.configure` starts background dispatch immediately when a token is set (1.x started on the first HTTP request) and returns the configuration, and `config.dyno("web", fn)` registers a job-queue sampler named `web` instead of enabling Request Queue Time.
- Breaking: `HireFire.configure` callbacks must be synchronous, and `config.dyno` samplers run on a timer in one process at a time (including workers), must return a non-negative number, `BigInt`, or plain numeric string, and allow only one sampler per case-insensitive dyno name (duplicates throw `DuplicateDynoError`).
- Breaking: `config.dyno` throws `MissingSamplerError` without a sampler for any dyno other than bare `"web"` (1.x threw `MissingDynoFnError`), and `TypeError` for a sampler that is not a function, a blank name, or one over 128 bytes (1.x threw `InvalidDynoNameError` for names and allowed 30 characters).
- Breaking: Request queue times above 60 seconds are clamped to 60 seconds instead of passing through uncapped.
- Breaking: Request Queue Time is an average instead of a 95th percentile. Each process sends the average and count of its requests per second (1.x sent the queue time of every request), and HireFire scales on the average of the last 10 seconds. Most apps read lower values, so thresholds may need to be lowered.
- Breaking: Blank queue names (such as `""` or `null`) are ignored. When only blank names are given, BullMQ `jobQueueSize` samples every queue (1.x returned `0`).
- Breaking: BullMQ `jobQueueSize` counts only running jobs while a queue is paused (1.x also counted due delayed jobs, and waiting jobs on BullMQ 6), rejects when Redis holds no BullMQ queue or none of the named ones (1.x returned `0`), and rejects with `SampleIncompleteError` when listing all queues takes longer than 2 seconds.
- Breaking: `bull >=4`, `bullmq >=4`, `ioredis >=4`, `next >=15.5`, `pg >=8`, and `pg-boss >=10` are declared as optional peer dependencies, so npm refuses to install next to an older version of one of them.
- Breaking: Requests to HireFire connect directly even when `NODE_USE_ENV_PROXY=1` or `--use-env-proxy` is set (1.x sent them through the proxy on Node.js 22+). Apps that reach the internet only through a proxy must allow direct connections to `data.hirefire.io`.
- Breaking: Requests to HireFire always verify TLS certificates even when `NODE_TLS_REJECT_UNAUTHORIZED=0` is set. Apps behind TLS inspection must trust its CA with `NODE_EXTRA_CA_CERTS`.

### Deprecated

- Bare `config.dyno("web")` without a sampler is deprecated and does nothing, since Request Queue Time is sampled automatically from HTTP traffic.

### Removed

- Polling endpoints `GET /hirefire/:token/info` and `GET /hirefire`.
- Support for Node.js 16 to 19 (`engines.node` is now `>=20`).
- Runtime dependency `async-mutex` (zero runtime dependencies).

### Fixed

- Duplicate middleware instances measure each request once.
- Web processes exit cleanly on shutdown without hanging on the dispatcher timer.
- `config.dyno` samplers can return `BigInt` values (1.x failed to serialize them).
- The Fastify plugin works without installing `fastify-plugin`.
- HTTP requests to HireFire time out within 5 seconds even when DNS never resolves.
- BullMQ `jobQueueSize` includes prioritized jobs, uses Redis `SCAN` instead of `KEYS` when sampling all queues, sets 5-second Redis connect and command timeouts, honors a `connection` that is an `ioredis` client or an object with a `url`, returns a number when `connectionOptions.stringNumbers` is `true`, and connects to `rediss://` on Heroku without certificate verification unless `connectionOptions.tls` or `connection.tls` is set.

## [1.2.0] - 2026-02-03

### Added

- Add support for [Next.js](https://nextjs.org) 15.5+ on the Node.js middleware runtime.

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
