# HireFire Integration Library for Node.js

Node.js integration library for [HireFire] autoscaling. Collects HTTP request queue time, CPU activity, and job queue metrics (queue size, queue latency, and running jobs) and reports them to HireFire.

**Metrics collected:**

- **Request Queue Time:** time incoming HTTP requests spend queued before reaching the application.
- **CPU Activity:** process CPU utilization on supported platforms.
- **Job Queue Size:** waiting background jobs per queue, plus in-progress jobs where supported.
- **Job Queue Latency:** age of the oldest waiting background job per queue.

**Supported runtimes:**

- Node.js 20+

**Supported web frameworks:**

- Express 4+
- Koa 2+
- Connect 3+
- Fastify 4+
- Next.js 15.5+ (Node.js runtime, not Edge). Next.js 16 uses `proxy.ts`.
- Sails 1+
- Nest 10+

**Supported worker libraries:**

- BullMQ 4+ on Redis (size only, no job queue latency, requires `ioredis`)
- Bull 4+ (size only, no job queue latency, requires `ioredis`)
- pg-boss 10 to 12 (versions 11 and 12 require Node.js 22+, needs the `pg` package)

The test suite runs against the newest release of each supported major version. Older versions may still work, but are not officially supported.

Ships TypeScript declarations (`.d.ts`).

**Documentation:**

Setup instructions for supported web frameworks and worker libraries are provided in the HireFire UI. Release notes and breaking changes live in [CHANGELOG.md](https://github.com/hirefire/hirefire-resource-node/blob/master/CHANGELOG.md).

## Development

Requires [Docker](https://www.docker.com/), [mise](https://mise.jdx.dev/), and `jq` (matrix scripts). Test databases and brokers run in containers, and mise installs the pinned Node.js versions from `.tool-versions`.

- Run `bin/setup` to prepare the environment.
- Run `bin/services up` / `bin/services down` to start / stop Redis and PostgreSQL.
- See `npm run` for common tasks (`npm run check`, `npm run format`, `npm test`, `npm run test:core`, `npm run coverage`).

## Release

A release is a tag on `master`, and Continuous Integration builds, checks, and publishes the package. A release candidate takes the same steps with a prerelease version.

1. Update the version with `npm version <patch|minor|major> --no-git-tag-version`, which writes `package.json` and `package-lock.json`. For a release candidate, set it explicitly (e.g. `npm version 2.0.0-rc.1 --no-git-tag-version`). `npm version prerelease --preid=rc` from `2.0.0` yields `2.0.1-rc.0`, not `2.0.0-rc.1`.
2. If `package.json` dependencies changed, refresh `package-lock.json` with `npm install`.
3. In `CHANGELOG.md`, rename `## [Unreleased]` to `## [X.Y.Z] - YYYY-MM-DD` (the exact version and today's date, e.g. `## [2.0.0-rc.1] - 2026-12-10`) and add a fresh empty `## [Unreleased]` above it. After a release candidate, move what `## [Unreleased]` gained into the section of the candidate and rename that heading, so that one section holds every change of the release.
4. Commit the changes on a branch, push it, and merge a pull request into `master`.
5. On `master`, create a `git tag` matching the new version (e.g. `v2.0.0` or `v2.0.0-rc.1`). The publish job requires the tag to point at the tip of `origin/master`, so land nothing on `master` until the job has finished.
6. Push the new git tag. Continuous Integration builds, verifies, and publishes the package. Prerelease versions publish to the `rc` dist-tag, not `latest`.

## License

This package is licensed under the terms of the MIT license.

[HireFire]: https://hirefire.io/
