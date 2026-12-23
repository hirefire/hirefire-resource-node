const net = require("net")
const nock = require("nock")
const { Client } = require("../dist/client")
const { until } = require("./support")
const { useFakeClock } = require("./macro/helpers")

describe("test support", () => {
  test("a request that no test intercepts never leaves the machine", async () => {
    const connect = jest.spyOn(net.Socket.prototype, "connect")
    const client = new Client({ token: "test-token-value" })
    nock.cleanAll()
    try {
      await expect(client.submitSamples("[]")).rejects.toThrow(
        "Disallowed net connect",
      )
      expect(connect).not.toHaveBeenCalled()
    } finally {
      await client.close()
    }
  })

  test("until times out even while Date.now is frozen by useFakeClock", async () => {
    useFakeClock()
    try {
      await expect(
        until(() => false, { timeout: 30, interval: 5 }),
      ).rejects.toThrow("condition not met in time")
    } finally {
      jest.useRealTimers()
    }
  })
})
