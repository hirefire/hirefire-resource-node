# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Job metrics are pushed to HireFire instead of being read from an HTTP poll of the app.
- Worker libraries configured in the HireFire UI are sampled automatically without a `config.dyno` sampler in the app.
- CPU activity is sampled automatically on supported platforms when the process is identified, and HTTP request counts (Requests Per Minute) are collected alongside Request Queue Time.
- Metrics are sent from a worker thread of the client so request queue time and CPU keep reaching HireFire while a request blocks the event loop. Where the thread cannot start, the client sends from the event loop.
- `HIREFIRE_DISPATCH_THREAD=false` or `config.dispatchThread = false` sends from the event loop instead of the worker thread to save per-process thread memory. A value set in code wins over the variable.
- `HireFire.configure()` and `HireFire.boot()` start metric collection when a token is set, except in `heroku run` dynos and the Heroku release phase. A `cluster` primary that has forked workers, or a worker thread below a parent thread that loaded the client, starts only with the first request it serves. `HireFire.reset()` stops the dispatcher and clears configuration until `configure()` or `boot()` runs again.
- `config.token` sets the HireFire token in code. 1.x read only `HIREFIRE_TOKEN`.
- `HIREFIRE_SERVICE_NAME` overrides the platform-provided process name. On Heroku the name comes from `DYNO`, and a warning is logged when `HIREFIRE_SERVICE_NAME` disagrees with `DYNO`.
- `HIREFIRE_BULLMQ_URL` and `HIREFIRE_BULL_URL` configure the Redis URL for UI-configured BullMQ and classic Bull samples (direct `jobQueueSize` calls do not read them). `HIREFIRE_PG_BOSS_URL` and `HIREFIRE_PG_BOSS_SCHEMA` configure the Postgres URL and schema for pg-boss samples that omit them.
- `jobQueueWorking` reports in-progress job counts for BullMQ, classic Bull, and pg-boss. Active jobs whose worker lock or expiry elapsed count as waiting rather than in progress.
- Support classic Bull job queue size through `hirefire-resource/macro/bull` (latency throws `JobQueueLatencyUnsupportedError`). Waiting jobs of a globally paused queue are excluded while running jobs still count.
- pg-boss 10 to 12 (`hirefire-resource/macro/pg-boss` and `hirefire-resource/macro/pg_boss`): job queue size, latency, and working counts. Dependency-blocked jobs are excluded on schemas that track them, and pg-boss 12.40+ excludes waiting jobs of paused queues while counting running jobs. Versions 11 and 12 require Node.js 22+.
- On Heroku, pg-boss samples connect to Postgres over SSL without certificate verification unless `connectionOptions.ssl`, `PGSSLMODE`, or an SSL parameter in the URL sets it otherwise.
- BullMQ, classic Bull, and pg-boss `jobQueueSize` accept `skipWorking: true` to count waiting jobs only.
- A `config.dyno` sampler may return a `BigInt`, such as a database row count. 1.x could not serialize `BigInt` into JSON.
- Support Node.js 22, 24, and 26, Express 5, Fastify 5, Koa 3, Nest 11 and 12, Next.js 15.5+ and 16, and BullMQ 5 and 6.
- Ship TypeScript declarations and public subpath exports (`hirefire-resource/configuration`, `hirefire-resource/errors`, `hirefire-resource/macro/bull`, `hirefire-resource/macro/pg-boss`, and `hirefire-resource/macro/pg_boss`).

### Changed

- Request queue time and request counts are sampled automatically from HTTP traffic. `config.dyno("web")` is not required.
- Breaking: Metrics are sent to `data.hirefire.io` over HTTPS from every web and worker process that collects them. 1.x sent request queue time to `logdrain.hirefire.io` and answered polls for job metrics. Apps that restrict outbound traffic must allow `data.hirefire.io`.
- A `config.dyno` sampler runs on a timer in one process of the app at a time, which can be a worker. 1.x called it in the web process while answering the poll.
- Breaking: A `config.dyno` sampler must return a non-negative number, `BigInt`, or plain decimal numeric string such as `"5"` or `"1.5"`. Any other return value, such as `null`, `"-1"`, or `"5 jobs"`, is logged and no sample is sent.
- Breaking: `bull`, `bullmq`, `ioredis`, `next`, `pg`, and `pg-boss` are declared as optional peer dependencies (`bull >=4`, `bullmq >=4`, `ioredis >=4`, `next >=15.5`, `pg >=8`, `pg-boss >=10`). BullMQ and classic Bull samples use the app's `ioredis` package, resolved from the library or the process working directory.
- Breaking: Next.js support starts at 15.5 on the Node.js middleware runtime (not the Edge runtime).
- Breaking: `HireFire.configure` callbacks must be synchronous.
- On Heroku, BullMQ samples over `rediss://` connect without certificate verification unless `connectionOptions.tls` overrides it. 1.x required that option on every sample.
- Breaking: A BullMQ sample without queue names rejects with `SampleIncompleteError` (from `hirefire-resource/errors`) when listing queues takes more than 2 seconds. 1.x had no limit.
- Breaking: BullMQ `jobQueueSize` excludes waiting jobs of paused queues while keeping running jobs (a paused worker does not pause the queue). 1.x counted active and due delayed jobs of a paused queue.
- Breaking: A BullMQ sample fails when none of its queues exists in Redis (1.x returned `0`).
- Blank queue names are ignored, a call with only blank names measures all queues, and duplicate queue names are counted once.
- Breaking: Requests to HireFire verify TLS certificates even when `NODE_TLS_REJECT_UNAUTHORIZED=0` is set. Apps behind a custom-CA proxy must trust that CA, such as via `NODE_EXTRA_CA_CERTS`.
- Process names accept any non-empty string up to 128 bytes, removing the 1.x letter-start charset and 30-character limit. Invalid names throw `TypeError` instead of `InvalidDynoNameError`.
- `config.dyno` without a sampler throws `MissingSamplerError` except for `"web"` (1.x threw `MissingDynoFnError`). Non-function samplers and extra arguments throw `TypeError`. A `"web"` declaration with a sampler is sampled like any other name instead of being ignored.
- Breaking: A second `config.dyno` sampler for the same name (case-insensitive) throws `DuplicateDynoError` (1.x kept both). `MissingSamplerError` and `DuplicateDynoError` are exported from `hirefire-resource/errors` and as statics on `Configuration`.

### Deprecated

- Bare `config.dyno("web")` without a sampler is deprecated and does nothing, since request queue time is sampled automatically from HTTP traffic.

### Removed

- Polling endpoints `GET /hirefire/:token/info` and `GET /hirefire`.
- Official support for Node.js 16 to 19.
- Runtime dependency `async-mutex` (the package now ships with zero runtime dependencies).
- Internal properties that 1.x left accessible on configuration (`config.web` and `config.workers`).

### Fixed

- Request queue time caps waits over 60 seconds at 60 seconds so a forged or stale request-start header cannot report an unbounded queue time.
- A request that passes through a HireFire middleware twice is measured once.
- The Fastify plugin works without installing `fastify-plugin`.
- BullMQ `jobQueueSize` includes prioritized jobs (1.x omitted them).
- HTTP requests to HireFire time out within 5 seconds even when DNS never resolves.
- BullMQ samples time out within 10 seconds when Redis does not respond.
- BullMQ samples without queue names use Redis `SCAN` instead of `KEYS`.
- Passing an `ioredis` client as `connection` to a BullMQ sample reads that client's Redis instead of `localhost:6379`.
- Whitespace-only `REDIS_TLS_URL`, `REDIS_URL`, `REDISTOGO_URL`, `REDISCLOUD_URL`, and `OPENREDIS_URL` values are treated as unset, and surrounding whitespace is trimmed.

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
