const { execFileSync } = require("child_process")
const path = require("path")
const pkg = require("../package.json")
const bull = require("../dist/macro/bull")
const bullmq = require("../dist/macro/bullmq")
const pgBoss = require("../dist/macro/pg_boss")

const files = Object.values(pkg.exports).flatMap((entry) =>
  entry.default ? [entry.default] : [],
)

describe("first-party adapter published surface", () => {
  test.each([
    ["bull", bull, ["JobQueueLatencyUnsupportedError"]],
    ["bullmq", bullmq, ["JobQueueLatencyUnsupportedError"]],
    ["pg_boss", pgBoss, []],
  ])("%s exports its three macros and no plan hook", (_name, macro, errors) => {
    expect(Object.keys(macro).sort()).toEqual(
      [...errors, "jobQueueLatency", "jobQueueSize", "jobQueueWorking"].sort(),
    )
  })

  test("under native ESM the default import is the client, the namespace is not, and macros, errors, and the statics of the configuration import by name", () => {
    const script = `
      import HireFire from "./dist/index.js"
      import * as namespace from "./dist/index.js"
      import Configuration, {
        MAX_NAME_BYTES,
        MissingSamplerError as configurationMissingSampler,
        DuplicateDynoError as configurationDuplicateDyno,
      } from "./dist/configuration.js"
      import {
        jobQueueSize as bullmqSize,
        jobQueueWorking as bullmqWorking,
        jobQueueLatency as bullmqLatency,
        JobQueueLatencyUnsupportedError as bullmqError,
      } from "./dist/macro/bullmq.js"
      import {
        jobQueueSize as bullSize,
        jobQueueWorking as bullWorking,
        jobQueueLatency as bullLatency,
        JobQueueLatencyUnsupportedError as bullError,
      } from "./dist/macro/bull.js"
      import {
        jobQueueSize as pgBossSize,
        jobQueueWorking as pgBossWorking,
        jobQueueLatency as pgBossLatency,
      } from "./dist/macro/pg_boss.js"
      import {
        MissingQueueError,
        JobQueueLatencyUnsupportedError,
        MissingSamplerError,
        DuplicateDynoError,
        SampleIncompleteError,
        RequestError,
      } from "./dist/errors.js"
      import connect from "./dist/middleware/connect.js"
      import express from "./dist/middleware/express.js"
      import koa from "./dist/middleware/koa.js"
      import fastify from "./dist/middleware/fastify.js"
      import { middleware as nextMiddleware, withHireFire } from "./dist/middleware/next.js"
      console.log(JSON.stringify({
        client: typeof HireFire.configure,
        namespace: typeof namespace.configure,
        configuration: typeof Configuration,
        configurationStatics: [
          MAX_NAME_BYTES === Configuration.MAX_NAME_BYTES,
          configurationMissingSampler === MissingSamplerError,
          configurationDuplicateDyno === DuplicateDynoError,
        ],
        macros: [
          bullmqSize,
          bullmqWorking,
          bullmqLatency,
          bullSize,
          bullWorking,
          bullLatency,
          pgBossSize,
          pgBossWorking,
          pgBossLatency,
        ].map((macro) => typeof macro),
        macroErrors: [bullmqError.name, bullError.name],
        errors: [
          MissingQueueError.name,
          JobQueueLatencyUnsupportedError.name,
          MissingSamplerError.name,
          DuplicateDynoError.name,
          SampleIncompleteError.name,
          RequestError.name,
        ],
        middleware: [connect, express, koa, fastify, nextMiddleware, withHireFire].map(
          (fn) => typeof fn,
        ),
      }))
    `
    const output = execFileSync(
      process.execPath,
      ["--input-type=module", "-e", script],
      {
        cwd: path.join(__dirname, ".."),
        env: { PATH: process.env.PATH },
        encoding: "utf8",
      },
    )

    expect(JSON.parse(output)).toEqual({
      client: "function",
      namespace: "undefined",
      configuration: "function",
      configurationStatics: [true, true, true],
      macros: Array(9).fill("function"),
      macroErrors: [
        "JobQueueLatencyUnsupportedError",
        "JobQueueLatencyUnsupportedError",
      ],
      errors: [
        "MissingQueueError",
        "JobQueueLatencyUnsupportedError",
        "MissingSamplerError",
        "DuplicateDynoError",
        "SampleIncompleteError",
        "RequestError",
      ],
      middleware: Array(6).fill("function"),
    })
  })

  test("a compiled default import is the module, since none claims to be an ES module", () => {
    const claims = files.filter(
      (file) => require(path.join("..", file)).__esModule !== undefined,
    )

    expect(files).toHaveLength(12)
    expect(claims).toEqual([])
  })

  test("no export is a getter, which an automatic mock of Jest leaves out", () => {
    const getters = files.flatMap((file) => {
      const module = require(path.join("..", file))
      return Object.entries(Object.getOwnPropertyDescriptors(module))
        .filter(([, property]) => property.get)
        .map(([name]) => `${file} ${name}`)
    })

    expect(getters).toEqual([])
  })
})
