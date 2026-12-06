## HireFire Integration Library for Node.js Applications

This package integrates Node.js applications running on [Heroku] with [HireFire]'s autoscalers. It collects HTTP, CPU, and job metrics so HireFire can scale web and worker processes based on Request Queue Time, Requests Per Minute, CPU Activity, Job Queue Latency, and Job Queue Size.

**Supported runtimes:**

- Node.js 20+

**Supported web frameworks:**

- Express 4+
- Koa 2+
- Connect 3+
- Fastify 4+
- Next.js 15.5+ (Node.js middleware runtime, not Edge). Next.js 16 uses `proxy.ts`.
- Sails 1+
- Nest 10+

**Supported worker libraries:**

- BullMQ 4+ on Redis (size only, no job queue latency, needs the `ioredis` package, which BullMQ 6 no longer installs: an app that gives BullMQ 6 another Redis client adds `ioredis` for HireFire). The PostgreSQL backend of BullMQ 6 is not supported
- Bull 4+ (classic OptimalBits/bull, size only, no job queue latency, needs the `ioredis` package)
- pg-boss 10 to 12 (job queue size and latency via read-only SQL, versions 11 and 12 require Node.js 22+, needs the `pg` package)

The test suite runs against the newest release of each supported major version of each runtime and library. Older versions may still work, but are not officially supported.

**Processes that report:**

Metric collection starts with `HireFire.configure()`, `HireFire.boot()`, or the first request through the middleware, in every process that has a token. A `heroku run` dyno and the release phase of Heroku start nothing.

Two places report only when they serve requests themselves. `configure` and `boot` start nothing there, and the first request through the middleware does:

- A `cluster` primary that has forked workers. Its workers report. A primary stops at its first fork, unless it has served a request by then.
- A worker thread below a thread that has loaded the client, such as a helper thread of the app. The thread above it reports.

A worker thread with no client above it starts with `configure` or `boot` like any process. That is the case for an app that its server runs in a worker thread.

After `await HireFire.reset()`, nothing starts again until `configure` or `boot` runs, so a request that is still being served during a shutdown does not restart it.

**A busy event loop:**

A process that reports starts one worker thread of the client, which sends the metrics and reads the CPU. The middleware measures each request on the thread of the app and hands the measurement over, so request queue time and CPU keep reaching HireFire while a request blocks the event loop, for example with server-side rendering or a large JSON body. The thread adds about 8 to 16 MB of memory to each process that reports, depending on the Node.js version, and up to about 25 MB after requests to HireFire have failed for a while.

When the thread cannot start, or its file is not on disk, as in a bundle that leaves out the files of the package, the client sends from the event loop of the app and reports nothing while that loop is blocked.

**Turning the thread off:**

The thread is on by default. An app that is short on memory can send from its event loop instead, which saves the memory of the thread in each process. Request queue time and CPU then stop reaching HireFire while a request blocks the event loop. Turn the thread off with an environment variable:

```sh
HIREFIRE_DISPATCH_THREAD=false
```

On Heroku, set it with `heroku config:set HIREFIRE_DISPATCH_THREAD=false`. The values `false`, `0`, and `no` turn the thread off, and any other value leaves it on.

Or turn it off in code:

```js
HireFire.configure((config) => {
  config.dispatchThread = false
})
```

A value set in code wins over the variable, and `config.dispatchThread = null` hands the choice back to the variable. The setting is read when metric collection starts, so a process that is running takes a change at its next start.

**Connections on Heroku:**

On a Heroku dyno, BullMQ and Bull samples over `rediss://` and pg-boss samples connect without certificate verification, because Heroku Key-Value Store and Heroku Postgres use certificates that no trust store knows. This holds for every Redis and every database that a sample reaches from a dyno. An explicit setting always wins:

- BullMQ and Bull: `connectionOptions.tls` of the macro, for example `connectionOptions: { tls: {} }` to verify the certificate.
- pg-boss: `connectionOptions.ssl` of the macro, the `PGSSLMODE` variable, or an SSL parameter in the database URL.

**Types:**

The package ships `.d.ts` declarations for TypeScript consumers. Under native ESM the default import is the client: `import HireFire from "hirefire-resource"`. A namespace import (`import * as HireFire from "hirefire-resource"`) is not the client and has no `configure`. The macros and the error classes can be imported by name.

**Documentation:**

Changelog lives in [CHANGELOG.md](https://github.com/hirefire/hirefire-resource-node/blob/master/CHANGELOG.md). Setup instructions for supported web frameworks and worker libraries are provided in the HireFire UI during installation.

## Upgrading from 1.x

Version 2.0 pushes every metric to HireFire, where 1.x answered a poll for job metrics. Each process that collects metrics sends them to `data.hirefire.io` over HTTPS, so a network policy that limits outbound traffic has to allow that host. 1.x sent request queue time to `logdrain.hirefire.io`.

- **Requirements:** Node.js 20 or later. Next.js 15.5 or later, on the Node.js middleware runtime. BullMQ samples need the `ioredis` package of the app. Where the app has them installed: BullMQ 4, Bull 4, ioredis 4, pg 8, and pg-boss 10 or later.
- **Required changes:** A `HireFire.configure` callback has to be synchronous. An app that reaches HireFire through a proxy that signs the connection with its own certificate has to trust the CA of that proxy, for example with `NODE_EXTRA_CA_CERTS`, because `NODE_TLS_REJECT_UNAUTHORIZED=0` no longer applies to these requests. A `config.dyno` sampler has to return a non-negative number or `BigInt`, or a string that holds one in plain decimal digits, such as `"5"` or `"1.5"`, which is what `pg` returns for `COUNT(*)`. One that returns `null` or another string needs a change. A dyno name takes one sampler, and names are compared without case, so a `HireFire.configure` callback that declares one may run once in a process. A BullMQ sample without queue names has to name its queues when listing them takes more than 2 seconds.
- **Where a sampler runs:** A `config.dyno` sampler runs from a timer of the library, in one process of the app at a time, which can be a worker. 1.x called it in the web process.
- **Lines that can go:** `config.dyno("web")` without a sampler, which does nothing now. The `connectionOptions.tls` setting that 1.x needed for BullMQ samples on Heroku. The `fastify-plugin` package, when the app installed it for the HireFire plugin alone.
- **Metrics that read differently:** Request queue time counts a wait of more than 60 seconds as 60 seconds. BullMQ `jobQueueSize` counts prioritized jobs, and no longer counts the due delayed jobs of a paused queue. A BullMQ sample fails when none of its queues is in Redis, where 1.x read 0.

Every change is listed in [CHANGELOG.md](https://github.com/hirefire/hirefire-resource-node/blob/master/CHANGELOG.md).

## Development

Requires [Docker](https://www.docker.com/), [mise](https://mise.jdx.dev/), and `jq` (matrix scripts). Redis (BullMQ / classic Bull) and PostgreSQL (pg-boss) for the macro tests run in containers, and mise installs the pinned Node.js versions from `.tool-versions`. `bin/services up` starts them on Docker-assigned free host ports recorded in a git-ignored `.env` (read by the test suite). `bin/services down` stops them and removes `.env`. Because the ports are assigned fresh at startup, multiple worktrees can run side by side without conflicting with each other or with any system-wide databases.

- Run `bin/setup` to prepare the environment.
- Run `bin/services up` / `bin/services down` to start / stop Redis and PostgreSQL.
- See `npm run` for common tasks (`npm run check`, `npm run format`, `npm test`, `npm run test:core`).
- Run `npm run coverage` to run every cell with line and branch coverage. It prints the merged totals per file and fails below the floor in `tools/bin/coverage-report`.
- See [`tools/README.md`](https://github.com/hirefire/hirefire-resource-node/blob/master/tools/README.md) for the checks beyond the test suite: mutation testing, the fault runs, the soak, and the golden copies of the public API and the wire requests.

## Release

A release is a tag on `master`, and Continuous Integration builds, checks, and publishes the package. A release candidate takes the same steps with a prerelease version.

1. Update the version with `npm version <patch|minor|major> --no-git-tag-version`, which writes `package.json` and `package-lock.json`. For a release candidate, set it explicitly (for example `npm version 2.0.0-rc.1 --no-git-tag-version`). `npm version prerelease --preid=rc` from `2.0.0` yields `2.0.1-rc.0`, not `2.0.0-rc.1`.
2. If `package.json` dependencies changed, refresh `package-lock.json` with `npm install`.
3. In `CHANGELOG.md`, rename `## [Unreleased]` to `## [X.Y.Z] - YYYY-MM-DD` (the exact version and today's date, e.g. `## [2.0.0-rc.1] - 2026-12-10`) and add a fresh empty `## [Unreleased]` above it. After a release candidate, move what `## [Unreleased]` gained into the section of the candidate and rename that heading, so that one section holds every change of the release.
4. Commit changes with `git commit`.
5. On `master`, create a `git tag` matching the new version (e.g., `v2.0.0` or `v2.0.0-rc.1`). The publish job requires the tag to point at the tip of `origin/master`, so land nothing on `master` until the job has finished.
6. Push the new git tag. Continuous Integration will handle the distribution process. Prerelease versions publish to the `rc` dist-tag, not `latest`.

## License

This package is licensed under the terms of the MIT license.

[HireFire]: https://hirefire.io/
[Heroku]: https://heroku.com/
