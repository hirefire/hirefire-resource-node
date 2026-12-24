const { capture } = require("../support")
const HireFire = require("../../dist")
const { Loop } = require("../../dist/dispatcher/loop")

describe("Loop", () => {
  test("logs what a pass throws, and returns", async () => {
    const lines = capture()
    const loop = new Loop(HireFire.configuration)

    await loop.guard(() => {
      throw new Error("a pass failed")
    })

    expect(lines).toEqual([["error", "[HireFire] Error: a pass failed"]])
  })

  test("tells a pass when it comes more than a tenth of a second late", async () => {
    const loop = new Loop(HireFire.configuration)
    const pauses = [1000, 1100, 1101, 1000]
    const late = []
    let now = 0
    jest.spyOn(performance, "now").mockImplementation(() => now)
    jest.spyOn(loop, "pause").mockImplementation(async () => {
      now += pauses.shift()
    })

    await loop.cycle((value) => {
      late.push(value)
      if (pauses.length === 0) loop.halt()
    })

    expect(late).toEqual([false, false, false, true, false])
  })

  test("halt wakes paused callers, clears their timers, and empties sleepers", async () => {
    jest.useFakeTimers()
    try {
      const loop = new Loop(HireFire.configuration)
      let woken = false
      const waiting = loop.pause(10).then(() => {
        woken = true
      })

      expect(loop._sleepers.size).toBe(1)
      expect(jest.getTimerCount()).toBe(1)

      loop.halt()
      await waiting

      expect(woken).toBe(true)
      expect(loop._sleepers.size).toBe(0)
      expect(jest.getTimerCount()).toBe(0)
      loop.halt()
      expect(loop._sleepers.size).toBe(0)
    } finally {
      jest.useRealTimers()
    }
  })

  test("join resolves true when running rejects, without an unhandled rejection", async () => {
    jest.useFakeTimers()
    const unhandled = []
    const onUnhandled = (error) => unhandled.push(error)
    process.on("unhandledRejection", onUnhandled)
    try {
      const rejected = Promise.reject(new Error("loop crashed"))

      const joined = await Loop.join(rejected, 5)
      await Promise.resolve()

      expect(joined).toBe(true)
      expect(jest.getTimerCount()).toBe(0)
      expect(unhandled).toEqual([])
    } finally {
      process.off("unhandledRejection", onUnhandled)
      jest.useRealTimers()
    }
  })
})
