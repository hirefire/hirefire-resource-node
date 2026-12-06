# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Job metrics are pushed to HireFire instead of being read from a poll of the app.
- A worker library that is set up in the HireFire UI is sampled without a `config.dyno` block in the app.
- CPU activity is sampled automatically on supported platforms when the process is identified.
- Metrics are sent from a worker thread of the client, so request queue time and CPU keep reaching HireFire while a request blocks the event loop of the app. Where the thread cannot start, the client sends from the event loop.
- `HIREFIRE_DISPATCH_THREAD=false` or `config.dispatchThread = false` sends from the event loop instead of the worker thread, which saves the memory of the thread in each process. A value set in code wins over the variable, and without either the thread is on.
- `HireFire.configure()` and `HireFire.boot()` start metric collection when a token is set, except in a `heroku run` dyno and in the release phase of Heroku. A `cluster` primary that has forked workers, a worker thread below a thread that has loaded the client, and a worker thread of a process whose main thread loads the client, start it with the first request they serve, and not with `configure` or `boot`. A worker thread that started before the main thread loaded the client stops when it does, unless it has served a request. `HireFire.reset()` stops the dispatcher and clears configuration, and nothing starts again until `configure` or `boot` runs.
- `config.token` can set the HireFire token in code. 1.x read only `HIREFIRE_TOKEN`.
- `HIREFIRE_SERVICE_NAME` sets the process name and overrides the name that the platform provides. On Heroku the name comes from `DYNO`, so the variable is not needed there. A Heroku config var applies to every dyno of the app, and a warning is logged when the variable and `DYNO` disagree.
- `HIREFIRE_BULLMQ_URL` and `HIREFIRE_BULL_URL` set the Redis URL for the BullMQ and classic Bull samples of a worker library that is set up in the HireFire UI. A `jobQueueSize` call in the app does not read them. `HIREFIRE_PG_BOSS_URL` and `HIREFIRE_PG_BOSS_SCHEMA` set the Postgres URL and schema for every pg-boss sample that passes none.
- The BullMQ, Bull, and pg-boss samples of a worker library that is set up in the HireFire UI log once, at info, which Redis or PostgreSQL they read: `[HireFire] Plan samples for "bullmq" read rediss://***@host:6380/0.`, without the credentials, query, or fragment of the address.
- A line that the client logs for an error hides the credentials, query, and fragment of any URL that the error quotes.
- A BullMQ worker library that is set up in the HireFire UI, in an app that gives BullMQ 6 another Redis client than `ioredis`, logs that the samples read through `ioredis` and that the app should add it. It logged that BullMQ was not loaded.
- `jobQueueWorking` reports how many jobs are currently in progress for BullMQ, classic Bull, and pg-boss. A job whose worker is gone counts as waiting, not as in progress: on BullMQ and classic Bull an active job without its lock, on pg-boss an active job past its expiry.
- Classic Bull job queue size (latency is unsupported). The waiting jobs of a globally paused queue are left out, and jobs being processed still count.
- pg-boss 10 to 12: job queue size and job queue latency. Dependency-blocked jobs are excluded on schemas that track them. On pg-boss 12.40 and later, the waiting jobs of a paused queue (`pauseQueue`) are left out, and jobs being processed still count. Versions 11 and 12 require Node.js 22+.
- On Heroku, pg-boss samples connect to Postgres over SSL without certificate verification, as Heroku Postgres requires. `connectionOptions.ssl`, `PGSSLMODE`, or an SSL parameter in the URL sets it otherwise.
- BullMQ, classic Bull, and pg-boss `jobQueueSize` include jobs being processed, and `skipWorking: true` leaves them out.
- A sampler of `config.dyno` may return a `BigInt`, such as a row count from a database driver. It is reported as a number. 1.x could not write it into its JSON response.
- Support Node.js 22+.
- Support Express 5, Fastify 5, Koa 3, Nest 11 and 12, Next.js 15 and 16, and BullMQ 5 and 6.
- The package now ships TypeScript declarations.
- Requests to HireFire carry `User-Agent: hirefire-resource-node/<version>`. 1.x sent none.

### Changed

- Request queue time is sampled automatically from HTTP traffic. `config.dyno("web")` is not required.
- Breaking: Metrics go to `data.hirefire.io` over HTTPS, from every process that collects them, web and worker alike. 1.x sent request queue time to `logdrain.hirefire.io` and answered a poll for job metrics. An app that limits outbound traffic has to allow the new host.
- A `config.dyno` sampler runs from a timer of the library, in one process of the app at a time, which can be a worker. 1.x called it in the web process while it answered the poll.
- Breaking: A `config.dyno` sampler has to return a non-negative number or `BigInt`, or a string that holds one in plain decimal digits, such as `"5"` or `"1.5"`, which is sent as that number. `pg` returns `COUNT(*)` as such a string. Any other result, such as `null`, `"-1"`, or `"5 jobs"`, is logged and no sample is sent. 1.x put the result into its response without a check, and HireFire read a string as the number at its start.
- Breaking: `bull`, `bullmq`, `ioredis`, `next`, `pg`, and `pg-boss` are declared as optional peer dependencies, with the ranges `bull >=4`, `bullmq >=4`, `ioredis >=4`, `pg >=8`, and `pg-boss >=10`. An app that has an older major of one of those five installed gets a peer dependency conflict from npm. BullMQ samples use the `ioredis` package of the app, as on 1.x, and classic Bull samples use it too. Without it those job metrics are not collected. A package that is not found from the library is looked up from the working directory of the process.
- Breaking: Next.js support starts at 15.5, on the Node.js middleware runtime. 1.x named no version. The middleware does not run on the Edge runtime, which is the only middleware runtime of Next.js 14. 1.x could not send request queue time from the Edge runtime either, because it used the `https` module of Node.js.
- Process names may be any non-empty string up to 128 bytes. The 1.x letter-start charset and 30-character cap are gone. An invalid name throws `TypeError` (1.x threw `InvalidDynoNameError`).
- `config.dyno` without a sampler raises `MissingSamplerError` except when the name is `"web"` (1.x raised `MissingDynoFnError`). A sampler that is no function, and a third argument, throw `TypeError`. A `"web"` that has a sampler is sampled like any other name, where 1.x ignored the sampler.
- Breaking: A second `config.dyno` with a sampler for the same name raises `DuplicateDynoError`, and names are compared without case. 1.x kept both. A `HireFire.configure` callback that runs twice in a process declares its names twice. `MissingSamplerError` and `DuplicateDynoError` are exported from `hirefire-resource/errors` and as statics of the configuration class.
- Breaking: `HireFire.configure` callbacks must be synchronous.
- On Heroku, BullMQ samples over `rediss://` connect to Redis without certificate verification, as Heroku Key-Value Store requires. `connectionOptions.tls` sets it otherwise. 1.x needed that option on every sample.
- Breaking: A BullMQ sample without queue names fails with `SampleIncompleteError`, exported from `hirefire-resource/errors`, when listing the queues takes more than 2 seconds, and the error asks for queue names. 1.x had no limit.
- Breaking: BullMQ `jobQueueSize` leaves out the waiting jobs of a paused queue and keeps counting the jobs being processed. A paused worker (`Worker#pause`) does not pause the queue. 1.x counted the active and due delayed jobs of a paused queue.
- Breaking: A BullMQ sample fails when none of its queues is in Redis, and the error says that BullMQ's PostgreSQL backend and a prefix other than `bull` are not supported. A queue is in Redis once BullMQ created it or added a job to it. 1.x counted 0.
- Breaking: Requests to HireFire verify the certificate of the server also when `NODE_TLS_REJECT_UNAUTHORIZED=0` is set. 1.x followed the variable. An app that reaches HireFire through a proxy that signs the connection with its own certificate has to trust the CA of that proxy, for example with `NODE_EXTRA_CA_CERTS`.
- Requests to HireFire carry the token in `Authorization: Bearer <token>`. 1.x sent it in `HireFire-Token`.

### Deprecated

- Bare `config.dyno("web")` (no sampler) is deprecated. It does nothing. Request queue time is sampled automatically from HTTP traffic. The line can be removed. Leaving it does not break anything.

### Removed

- Serving `GET /hirefire/:token/info` and `GET /hirefire` when the token matched.
- Official support for Node.js 16 through 19.

### Fixed

- Request queue time counts a wait of more than 60 seconds as 60 seconds, so a request start far in the past, such as one in a forged header, cannot report an unbounded queue time. 1.x reported every wait as measured.
- The Fastify plugin works without the `fastify-plugin` package. 1.x required it and did not declare it as a dependency.
- BullMQ `jobQueueSize` includes prioritized jobs (1.x omitted them).
- HTTP requests to HireFire time out within five seconds even when DNS never completes.
- BullMQ samples fail within ten seconds when Redis does not respond.
- BullMQ samples with no queue names use Redis `SCAN` instead of `KEYS`.
- An ioredis client passed as `connection` to a BullMQ sample reads the Redis of that client. 1.x read `localhost:6379`.
- A `REDIS_TLS_URL`, `REDIS_URL`, `REDISTOGO_URL`, `REDISCLOUD_URL`, or `OPENREDIS_URL` that holds only white space counts as not set for a BullMQ sample, and white space around a URL is removed. 1.x passed either to ioredis.

## [1.2.0] - 2026-02-03

### Added

- Add support for [Next.js](https://nextjs.org).

## [1.1.1] - 2025-05-06

### Added

- Add connectionOptions to BullMQ jobQueueSize

## [1.1.0] - 2024-04-21

### Added

- Add support for [Fastify](https://fastify.dev).

## [1.0.1] - 2024-03-13

### Added

- Add support for dashes in `Worker` names to match the Procfile process naming format. `Worker` is implicitly used when configuring HireFire using the `Configuration#dyno` method.

## [1.0.0] - 2024-01-24

### Added

- Initial release.
