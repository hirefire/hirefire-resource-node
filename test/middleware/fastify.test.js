const request = require("supertest")
const { freezeDate } = require("../support")
const fastify = require("fastify")
const HireFireMiddlewareFastify = require("../../dist/middleware/fastify")
const HireFire = require("../../dist")
const { Dispatcher } = require("../../dist/dispatcher")

describe("Fastify", () => {
  let app
  let start

  beforeEach(async () => {
    app = fastify()
    app.register(HireFireMiddlewareFastify)
    app.get("/", async (request, reply) => reply.send("Hello"))
    await app.listen({ port: 0, host: "127.0.0.1" })
    start = jest.spyOn(Dispatcher.prototype, "start").mockReturnValue(true)
  })

  afterEach(async () => {
    await app.close()
  })

  test("passes through without a token", async () => {
    process.env.DYNO = "web.1"
    const response = await request(app.server)
      .get("/")
      .set("X-Request-Start", String(Date.now() - 1000))
    expect(response.status).toBe(200)
    expect(response.text).toBe("Hello")
    expect(HireFire.configuration.buffer.flush().web).toBeUndefined()
    expect(start).not.toHaveBeenCalled()
  })

  test("samples the web request and starts the dispatcher", async () => {
    process.env.HIREFIRE_TOKEN = "SOME_TOKEN"
    const second = freezeDate()
    process.env.DYNO = "web.1"

    const response = await request(app.server)
      .get("/")
      .set("X-Request-Start", String(second * 1000 - 1234))

    expect(response.status).toBe(200)
    expect(response.text).toBe("Hello")
    expect(HireFire.configuration.buffer.flush().web.rqt).toEqual({
      [second]: { sum: 1234, count: 1 },
    })
    expect(start).toHaveBeenCalled()
  })

  test("falls back to X-Queue-Start when X-Request-Start is absent", async () => {
    process.env.HIREFIRE_TOKEN = "SOME_TOKEN"
    const second = freezeDate()
    process.env.DYNO = "web.1"

    const response = await request(app.server)
      .get("/")
      .set("X-Queue-Start", String(second * 1000 - 1234))

    expect(response.status).toBe(200)
    expect(HireFire.configuration.buffer.flush().web.rqt).toEqual({
      [second]: { sum: 1234, count: 1 },
    })
  })
})
