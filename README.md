# HireFire Integration Library for Node.js

Collects HTTP request queue time, CPU activity, and job queue metrics (size, latency, and running jobs) from Node.js applications and reports them to [HireFire] for autoscaling.

**Metrics collected:**

- **Request Queue Time:** time incoming HTTP requests spend queued before reaching the application.
- **CPU Activity:** CPU use of the application's container, as a percentage of the CPU available to it.
- **Job Queue Size:** waiting background jobs, plus running jobs where supported.
- **Job Queue Latency:** how long the oldest waiting background job has been waiting.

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
- pg-boss 10 to 12 (versions 11 and 12 require Node.js 22+, requires `pg`)

The test suite runs against each supported major version, at or near its newest release. Older versions may still work, but are not officially supported.

Ships TypeScript declarations (`.d.ts`).

**Documentation:**

Setup instructions for each supported web framework and worker library are in the HireFire UI. Release notes and breaking changes are in [CHANGELOG.md](https://github.com/hirefire/hirefire-resource-node/blob/master/CHANGELOG.md).

## Development

Requires [Docker](https://www.docker.com/), [mise](https://mise.jdx.dev/), and `jq` (matrix scripts). Test databases and brokers run in containers, and mise installs the pinned Node.js versions from `.tool-versions`.

- Run `bin/setup` to prepare the environment.
- Run `bin/services up` / `bin/services down` to start / stop Redis and PostgreSQL.
- The source is TypeScript in `src`. `npm run build` compiles it to `dist`, which the tests run against and the package ships.
- See `npm run` for common tasks (`npm run check`, `npm run format`, `npm test`, `npm run test:core`, `npm run coverage`).

## Release

Releases are published by pushing a git tag on `master`. A release candidate follows the same steps with a prerelease version.

1. Update the version with `npm version <patch|minor|major> --no-git-tag-version`, which writes `package.json` and `package-lock.json`. For a release candidate, set it explicitly (e.g. `npm version 2.0.0-rc.1 --no-git-tag-version`). `npm version prerelease --preid=rc` from `2.0.0` yields `2.0.1-rc.0`, not `2.0.0-rc.1`.
2. If `package.json` dependencies changed, refresh `package-lock.json` with `npm install`.
3. In `CHANGELOG.md`, rename `## [Unreleased]` to `## [X.Y.Z] - YYYY-MM-DD` (the exact version and today's date, e.g. `## [2.0.0-rc.1] - 2026-12-10`) and add a new empty `## [Unreleased]` above it. For a later candidate or the final release, merge any new `[Unreleased]` entries into the candidate section and rename its heading so the release stays in one section.
4. Commit the changes on a branch, push it, and merge a pull request into `master`.
5. On `master`, create a `git tag` matching the new version (e.g. `v2.0.0` or `v2.0.0-rc.1`). The publish job checks that the tag points to the tip of `origin/master`, so do not merge anything else to `master` until the job finishes.
6. Push the tag. CI builds, checks, and publishes the package. Prereleases are not installed by default (`npm install` needs `@rc` or a pin).

## License

This package is licensed under the terms of the MIT license.

[HireFire]: https://hirefire.io/
