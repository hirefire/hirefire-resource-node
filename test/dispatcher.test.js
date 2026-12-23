const { AsyncLocalStorage } = require("node:async_hooks")
const { Dispatcher } = require("../dist/dispatcher")
const { Session } = require("../dist/dispatcher/session")

describe("Dispatcher", () => {
  test("a dispatcher started inside a request starts its session outside of that request's context", () => {
    const request = new AsyncLocalStorage()
    const seen = []
    jest.spyOn(Session.prototype, "start").mockImplementation(function () {
      seen.push(request.getStore())
      return this
    })

    const dispatcher = new Dispatcher({ logger: null })
    request.run({ id: "first request" }, () => dispatcher.start())

    expect(seen).toEqual([undefined])
  })
})
