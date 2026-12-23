const Strategy = require("../dist/strategy")

describe("strategy", () => {
  test("names every series once", () => {
    expect(Strategy.RQT).toBe("rqt")
    expect(Strategy.JQL).toBe("jql")
    expect(Strategy.JQS).toBe("jqs")
    expect(Strategy.CPU).toBe("cpu")
    expect(Strategy.WRK).toBe("wrk")
  })

  test("rqt accepts string", () => {
    expect(Strategy.rqt("rqt")).toBe(true)
  })

  test("rqt rejects other strategies", () => {
    expect(Strategy.rqt("jql")).toBe(false)
    expect(Strategy.rqt(undefined)).toBe(false)
  })
})
