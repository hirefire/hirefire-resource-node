const request = require("supertest")
const { freezeDate } = require("../support")
const sails = require("sails")
const HireFireMiddlewareExpress = require("../../dist/middleware/express")
const HireFire = require("../../dist")
const { Dispatcher } = require("../../dist/dispatcher")

describe("Sails", () => {
  let server
  let start

  beforeAll((done) => {
    sails.lift(
      {
        appPath: __dirname,
        port: 0,
        explicitHost: "127.0.0.1",
        log: { level: "silent", noShip: true },
        globals: false,
        hooks: {
          grunt: false,
          views: false,
          blueprints: false,
          pubsub: false,
          i18n: false,
          session: false,
        },
        http: {
          middleware: {
            hirefire: HireFireMiddlewareExpress,
            order: ["hirefire", "router"],
          },
        },
        routes: {
          "GET /": (_req, res) => res.status(200).send("Hello"),
        },
      },
      (err) => {
        if (err) return done(err)
        server = sails.hooks.http.server
        done()
      },
    )
  }, 30000)

  afterAll((done) => {
    sails.lower(done)
  })

  beforeEach(() => {
    start = jest.spyOn(Dispatcher.prototype, "start").mockReturnValue(true)
  })

  test("samples the web request and starts the dispatcher", async () => {
    process.env.HIREFIRE_TOKEN = "SOME_TOKEN"
    const second = freezeDate()
    process.env.DYNO = "web.1"

    const response = await request(server)
      .get("/")
      .set("X-Request-Start", String(second * 1000 - 1234))

    expect(response.status).toBe(200)
    expect(response.text).toBe("Hello")
    expect(HireFire.configuration.buffer.flush().web.rqt).toEqual({
      [second]: { sum: 1234, count: 1 },
    })
    expect(start).toHaveBeenCalled()
  })

  test("passes through without a token", async () => {
    process.env.DYNO = "web.1"
    const response = await request(server)
      .get("/")
      .set("X-Request-Start", String(Date.now() - 1000))
    expect(response.status).toBe(200)
    expect(response.text).toBe("Hello")
    expect(HireFire.configuration.buffer.flush().web).toBeUndefined()
    expect(start).not.toHaveBeenCalled()
  })

  test("falls back to X-Queue-Start when X-Request-Start is absent", async () => {
    process.env.HIREFIRE_TOKEN = "SOME_TOKEN"
    const second = freezeDate()
    process.env.DYNO = "web.1"

    const response = await request(server)
      .get("/")
      .set("X-Queue-Start", String(second * 1000 - 1234))

    expect(response.status).toBe(200)
    expect(response.text).toBe("Hello")
    expect(HireFire.configuration.buffer.flush().web.rqt).toEqual({
      [second]: { sum: 1234, count: 1 },
    })
  })
})
