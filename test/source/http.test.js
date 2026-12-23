const { freezeTime } = require("../support")
const { HTTP } = require("../../dist/source/http")
const { MetricsBuffer } = require("../../dist/buffer")

describe("HTTP", () => {
  let buffer

  beforeEach(() => {
    buffer = new MetricsBuffer()
  })

  test("name", () => {
    expect(new HTTP("api", buffer).name).toBe("api")
  })

  test("sample buffers request queue time", () => {
    freezeTime(100)
    new HTTP("web", buffer).sample(25)
    expect(buffer.flush().web.rqt).toEqual({
      100: { sum: 25, count: 1 },
    })
  })
})
