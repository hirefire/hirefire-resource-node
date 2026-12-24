const { compile } = require("../../types/compile")

test("the macros take the connections of a TypeScript app", () => {
  expect(
    compile(
      `
        import HireFire from "hirefire-resource"
        import {
          jobQueueLatency,
          jobQueueSize,
          jobQueueWorking,
        } from "hirefire-resource/macro/pg-boss"
        import { Client, Pool } from "pg"

        const url = process.env.DATABASE_URL
        const pool = new Pool({ connectionString: "postgres://127.0.0.1/app" })
        const client = new Client("postgres://127.0.0.1/app")

        HireFire.configure((config) => {
          config.dyno("url", () => jobQueueLatency("default", { connection: url }))
          config.dyno("connection", () =>
            jobQueueSize("default", { connection: pool, skipWorking: true }),
          )
          config.dyno("pool", () =>
            jobQueueSize(["default", "mailer"], { pool, schema: "jobs" }),
          )
          config.dyno("client", () =>
            jobQueueWorking("default", { connection: client }),
          )
          // @ts-expect-error
          config.dyno("null", async () => null)
        })

        // @ts-expect-error
        export const port = new Pool({ port: "5432" })
      `,
      { types: ["node"] },
    ),
  ).toEqual([])
}, 60_000)
