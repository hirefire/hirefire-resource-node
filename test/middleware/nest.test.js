require("reflect-metadata")
const request = require("supertest")
const { freezeDate } = require("../support")
const { NestFactory } = require("@nestjs/core")
const { Controller, Get, Module } = require("@nestjs/common")
const HireFireMiddlewareExpress = require("../../dist/middleware/express")
const HireFire = require("../../dist")
const { Dispatcher } = require("../../dist/dispatcher")

class AppController {
  index() {
    return "Hello"
  }
}
Controller()(AppController)
Get()(
  AppController.prototype,
  "index",
  Object.getOwnPropertyDescriptor(AppController.prototype, "index"),
)

class AppModule {}
Module({ controllers: [AppController] })(AppModule)

describe("Nest", () => {
  let app
  let start

  beforeEach(async () => {
    jest.restoreAllMocks()
    delete process.env.HIREFIRE_TOKEN
    delete process.env.DYNO
    app = await NestFactory.create(AppModule, { logger: false })
    app.use(HireFireMiddlewareExpress)
    await app.listen(0, "127.0.0.1")
    start = jest.spyOn(Dispatcher.prototype, "start").mockReturnValue(true)
  })

  afterEach(async () => {
    await app.close()
    jest.restoreAllMocks()
  })

  test("samples the web request and starts the dispatcher", async () => {
    process.env.HIREFIRE_TOKEN = "SOME_TOKEN"
    const second = freezeDate()
    process.env.DYNO = "web.1"

    const response = await request(app.getHttpServer())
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
    const response = await request(app.getHttpServer())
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

    const response = await request(app.getHttpServer())
      .get("/")
      .set("X-Queue-Start", String(second * 1000 - 1234))

    expect(response.status).toBe(200)
    expect(response.text).toBe("Hello")
    expect(HireFire.configuration.buffer.flush().web.rqt).toEqual({
      [second]: { sum: 1234, count: 1 },
    })
  })
})
