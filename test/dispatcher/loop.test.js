const { capture } = require("../support")
const HireFire = require("../../src")
const Loop = require("../../src/dispatcher/loop")

describe("Loop", () => {
  test("logs what a pass throws, and returns", async () => {
    const lines = capture()
    const loop = new Loop(HireFire.configuration)

    await loop.guard(() => {
      throw new Error("a pass failed")
    })

    expect(lines).toEqual([["error", "[HireFire] Error: a pass failed"]])
  })
})
