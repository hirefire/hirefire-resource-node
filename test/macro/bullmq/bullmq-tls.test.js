const fs = require("fs")
const net = require("net")
const path = require("path")
const tls = require("tls")
const { capture, withEnv } = require("../../support")
const HireFire = require("../../../dist")
const { Sampler } = require("../../../dist/sampler")
const { jobQueueSize } = require("../../../dist/macro/bullmq")
const IORedis = require("ioredis")

const fixtures = path.join(__dirname, "..", "..", "fixtures", "tls")
const redisPort = Number(process.env.REDIS_PORT || "6379")
const CLEAN_ENV = {
  DYNO: undefined,
  REDIS_URL: undefined,
  REDIS_TLS_URL: undefined,
  HIREFIRE_BULLMQ_URL: undefined,
}

describe("BullMQ over TLS with a certificate that no trust store knows", () => {
  let front
  let redis
  let url

  beforeAll(async () => {
    front = tls.createServer(
      {
        key: fs.readFileSync(path.join(fixtures, "self-signed.key")),
        cert: fs.readFileSync(path.join(fixtures, "self-signed.crt")),
      },
      (socket) => {
        const upstream = net.connect(redisPort, "127.0.0.1")
        socket.pipe(upstream).pipe(socket)
        socket.on("error", () => upstream.destroy())
        upstream.on("error", () => socket.destroy())
      },
    )
    front.on("tlsClientError", () => {})
    await new Promise((resolve) => front.listen(0, "127.0.0.1", resolve))
    url = `rediss://127.0.0.1:${front.address().port}/0`
  })

  afterAll(async () => {
    await new Promise((resolve) => front.close(resolve))
  })

  beforeEach(async () => {
    redis = new IORedis(`redis://127.0.0.1:${redisPort}/0`)
    await redis.flushdb()
    await redis.lpush("bull:default:wait", "1", "2", "3")
    await redis.hset("bull:default:meta", "opts.maxLenEvents", "10000")
  })

  afterEach(async () => {
    await redis.quit()
  })

  test("off a dyno the sample fails and its error names the certificate", async () => {
    await withEnv(CLEAN_ENV, async () => {
      await expect(
        jobQueueSize("default", { connection: url }),
      ).rejects.toThrow(/self.signed certificate/)
    })
  })

  test("off a dyno the sample works with connectionOptions.tls", async () => {
    await withEnv(CLEAN_ENV, async () => {
      expect(
        await jobQueueSize("default", {
          connection: url,
          connectionOptions: { tls: { rejectUnauthorized: false } },
        }),
      ).toBe(3)
    })
  })

  test("on a dyno the sample works without a setting", async () => {
    await withEnv({ ...CLEAN_ENV, DYNO: "worker.1" }, async () => {
      expect(await jobQueueSize("default", { connection: url })).toBe(3)
    })
  })

  test("on a dyno connectionOptions.tls that verifies the certificate is kept", async () => {
    await withEnv({ ...CLEAN_ENV, DYNO: "worker.1" }, async () => {
      await expect(
        jobQueueSize("default", {
          connection: url,
          connectionOptions: { tls: { rejectUnauthorized: true } },
        }),
      ).rejects.toThrow(/self.signed certificate/)
    })
  })

  test.each(["REDIS_URL", "HIREFIRE_BULLMQ_URL"])(
    "on a dyno a plan entry is sampled through %s",
    async (variable) => {
      await withEnv(
        { ...CLEAN_ENV, DYNO: "worker.1", [variable]: url },
        async () => {
          const lines = capture()

          await new Sampler(HireFire.configuration).round(
            [
              {
                name: "worker",
                strategy: "jqs",
                adapter: "bullmq",
                queues: ["default"],
              },
            ],
            () => true,
          )

          expect(lines).toEqual([
            ["info", `[HireFire] Plan samples for "bullmq" read ${url}.`],
          ])
          const data = HireFire.configuration.buffer.flush()
          expect(Object.values(data.worker.jqs)).toEqual([3])
        },
      )
    },
  )
})
