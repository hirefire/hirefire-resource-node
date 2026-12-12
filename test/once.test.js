const { capture } = require("./support")
const HireFire = require("../src")
const Once = require("../src/once")

describe("Once", () => {
  let lines
  let once

  beforeEach(() => {
    lines = capture()
    once = new Once(HireFire.configuration)
  })

  test("a line is logged the first time and not again", () => {
    for (let i = 0; i < 3; i++) {
      once.log("warn", "cpu_unresolved", () => "no identity")
    }

    expect(lines).toEqual([["warn", "no identity"]])
  })

  test("each key of a kind and each kind gets its own line", () => {
    once.log("error", "unknown_adapter", () => "first", "worker")
    once.log("error", "unknown_adapter", () => "second", "mailer")
    once.log("error", "unloaded_adapter", () => "third", "worker")
    once.log("error", "unknown_adapter", () => "fourth", "worker\0bullmq")
    once.log("error", "unknown_adapter", () => "fifth", "worker")

    expect(lines.map(([, message]) => message)).toEqual([
      "first",
      "second",
      "third",
      "fourth",
    ])
  })

  test("the text of a line is built when the line is logged, and not again", () => {
    const text = jest.fn(() => "built")
    for (let i = 0; i < 3; i++) once.log("warn", "costly", text, "key")

    expect(text).toHaveBeenCalledTimes(1)
    expect(lines).toEqual([["warn", "built"]])
  })

  test("the line is logged at the level given", () => {
    once.log("info", "a", () => "informed")
    once.log("error", "b", () => "failed")

    expect(lines).toEqual([
      ["info", "informed"],
      ["error", "failed"],
    ])
  })

  test("a kind remembers its last 256 keys", () => {
    expect(Once.LIMIT).toBe(256)
    for (let index = 1; index <= Once.LIMIT; index++) {
      once.log("warn", "queue", () => "line", index)
    }
    once.log("warn", "queue", () => "line", 1)
    expect(lines).toHaveLength(Once.LIMIT)

    once.log("warn", "queue", () => "line", Once.LIMIT + 1)
    once.log("warn", "queue", () => "line", 2)
    once.log("warn", "queue", () => "line", 1)
    expect(lines).toHaveLength(Once.LIMIT + 2)
  })

  test("the logger in use when the line is due receives it", () => {
    const later = capture()

    once.log("warn", "swapped", () => "to the new logger")

    expect(lines).toEqual([])
    expect(later).toEqual([["warn", "to the new logger"]])
  })

  test("a logger that throws does not throw into the caller", () => {
    HireFire.configuration.logger = {
      warn() {
        throw new Error("closed stream")
      },
    }

    expect(() => once.log("warn", "broken", () => "lost")).not.toThrow()
  })
})
