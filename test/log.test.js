const { capture } = require("./support")
const HireFire = require("../src")
const safeLog = require("../src/log")
const { Once } = safeLog

describe("safeLog", () => {
  test("delegates to the logger", () => {
    const logger = { error: jest.fn() }
    safeLog(logger, "error", "boom")
    expect(logger.error).toHaveBeenCalledWith("boom")
  })

  test("swallows a raising logger", () => {
    const logger = {
      error() {
        throw new Error("logger is broken")
      },
    }
    expect(() => safeLog(logger, "error", "boom")).not.toThrow()
  })

  test("swallows a rejecting logger", async () => {
    const unhandled = []
    const onUnhandled = (error) => unhandled.push(error)
    process.on("unhandledRejection", onUnhandled)
    try {
      const logger = {
        async info() {
          throw new Error("async logger failed")
        },
        warn() {
          return Promise.reject(new Error("warn logger failed"))
        },
        error() {
          return {
            then(_resolve, reject) {
              reject(new Error("thenable logger failed"))
            },
          }
        },
      }
      expect(() => safeLog(logger, "info", "first")).not.toThrow()
      expect(() => safeLog(logger, "warn", "second")).not.toThrow()
      expect(() => safeLog(logger, "error", "third")).not.toThrow()
      await new Promise((resolve) => setImmediate(resolve))
      expect(unhandled).toEqual([])
    } finally {
      process.off("unhandledRejection", onUnhandled)
    }
  })

  test("skips a logger that does not respond to the level", () => {
    expect(() => safeLog({}, "error", "boom")).not.toThrow()
  })

  test("safe with null logger", () => {
    expect(() => safeLog(null, "error", "boom")).not.toThrow()
  })

  test.each([
    [
      "rediss://user:secret@redis.example:6380/1",
      "rediss://***@redis.example:6380/1",
    ],
    ["redis://:secret@host/0?password=other#x", "redis://***@host/0"],
    ["redis://:pa?ss#wo@host/0", "redis://***"],
    ["redis://user:my secret@host:6379/0", "redis://***@host:6379/0"],
    ["redis://user:p\nSECRET@host:6379/0", "redis://***@host:6379/0"],
    [
      "redis://user:p\t\r\nSECRET@host:6379/0?password=other#frag",
      "redis://***@host:6379/0",
    ],
    ["redis://:pa?my secret@host/0", "redis://***"],
    ["postgres://db.example/app?password=secret", "postgres://db.example/app"],
    ["redis://host\n:6379", "redis://host\\n:6379"],
    ["redis://user:pass@host:6379/0", "redis://***@host:6379/0"],
    ["default:s3cret@redis.example:6379", "***@redis.example:6379"],
    ["//user:pass@redis.example:6379/0", "//***@redis.example:6379/0"],
    ["//user:pass@host/0?secret=1", "//***@host/0"],
    ["user:p@ss@host:6379?password=1", "***@host:6379"],
    ["default:pa?ss@redis.example:6379", "***"],
    ["//default:pa?ss@redis.example:6379", "//***"],
    ["default:s3cret@host:6379?next=https://other", "***@host:6379"],
    ["//user:pass@host:6379/0?next=http://other", "//***@host:6379/0"],
    ["host:6379", "host:6379"],
    ["//host:6379/0", "//host:6379/0"],
  ])("address names %j as %j", (url, expected) => {
    expect(safeLog.address(url)).toBe(expected)
  })

  test("formatError strips URL userinfo", () => {
    const text = safeLog.formatError(
      new Error("redis://user:secret@127.0.0.1:6379/0 failed"),
    )
    expect(text).not.toMatch(/secret/)
    expect(text).toMatch(/redis:\/\/\*\*\*@127\.0\.0\.1:6379\/0/)
  })

  test.each([
    [
      "connect failed for redis://:abc/def@host:6379",
      "Error: connect failed for redis://***@host:6379",
    ],
    [
      "redis://user:p@ss@host:6379/0 refused",
      "Error: redis://***@host:6379/0 refused",
    ],
    [
      "tried postgres://u:p@a/db and redis://:q@b:1",
      "Error: tried postgres://***@a/db and redis://***@b:1",
    ],
    [
      "no credentials in redis://host:6379/0 here",
      "Error: no credentials in redis://host:6379/0 here",
    ],
    ["mail user@example.com", "Error: mail user@example.com"],
    ["contact support@example.com", "Error: contact support@example.com"],
    ["redis://host:6379/0?password=secret", "Error: redis://host:6379/0?***"],
    ["redis://host:6379/0#secret", "Error: redis://host:6379/0#***"],
    [
      "rediss://user:secret@host:6380/0?password=other&ssl_cert_reqs=none",
      "Error: rediss://***@host:6380/0?***",
    ],
    [
      "postgres://host/app?password=secret failed",
      "Error: postgres://host/app?*** failed",
    ],
    ["redis://?password=secret", "Error: redis://?***"],
    ["what? who@host", "Error: what? who@host"],
    ["redis://host:6379/0?name=a@b failed", "Error: redis://*** failed"],
    ["redis://host:6379/0?password=p@ss", "Error: redis://***"],
    ["redis://:pa?ss@host:6379/0", "Error: redis://***"],
    ["redis://:pa#ss@host:6379/0", "Error: redis://***"],
  ])("formatError turns %j into %j", (message, expected) => {
    expect(safeLog.formatError(new Error(message))).toBe(expected)
  })

  test("formatError hides credentials that hold a white space outside ASCII", () => {
    expect(
      safeLog.formatError("redis://user:pa\xa0ss@word@host:6379 refused"),
    ).toBe("redis://***@host:6379 refused")
    expect(
      safeLog.formatError(
        "redis://user:pa\u{2028}ss\u{3000}@host:6379 refused",
      ),
    ).toBe("redis://***@host:6379 refused")
  })

  test.each([" ", "\t", "\n", "\v", "\f", "\r"])(
    "formatError ends the credentials of a URL at the white space %j",
    (space) => {
      expect(safeLog.formatError(`see redis://host${space}user@example`)).toBe(
        safeLog.formatError(`see redis://host${space}`) + "user@example",
      )
    },
  )

  test("formatError hides in every run what lies between its first :// and its last @", () => {
    const pattern = /(:\/\/)[^ \t\n\v\f\r]*@/g
    const alphabet = [":", "/", "/", "@", "a", "b", " "]
    let state = 20261203
    const next = () => {
      state ^= state << 13
      state ^= state >>> 17
      state ^= state << 5
      return state >>> 0
    }

    for (let round = 0; round < 5000; round++) {
      const text = Array.from(
        { length: 1 + (next() % 40) },
        () => alphabet[next() % alphabet.length],
      ).join("")

      expect(safeLog.formatError(text)).toBe(text.replace(pattern, "$1***@"))
    }
  })

  test("formatError takes less than two seconds for thousands of URLs in one run", () => {
    const text = "http://a,".repeat(16000)
    const started = performance.now()
    const formatted = safeLog.formatError(new Error(text))

    expect(performance.now() - started).toBeLessThan(2000)
    expect(formatted).toBe(`Error: ${text}`)
  })

  test("formatError names the class of an error and prints any other value as text", () => {
    expect(safeLog.formatError(new TypeError("bad"))).toBe("TypeError: bad")
    expect(safeLog.formatError("redis://a:b@c down")).toBe("redis://***@c down")
    expect(safeLog.formatError(undefined)).toBe("undefined")
  })

  test("formatError names the class of an error that sets no name of its own", () => {
    class DeepError extends Error {}
    class DeeperError extends TypeError {}

    expect(safeLog.formatError(new DeepError("bad"))).toBe("DeepError: bad")
    expect(safeLog.formatError(new DeeperError("bad"))).toBe("DeeperError: bad")
    expect(safeLog.formatError(new DeepError())).toBe("DeepError")
    expect(safeLog.formatError(new (class extends Error {})("bad"))).toBe(
      "Error: bad",
    )
  })

  test("formatError writes the text of the first inner error for an error without a text of its own", () => {
    const refused = new AggregateError(
      [
        new Error("connect ECONNREFUSED ::1:6379"),
        new Error("connect ECONNREFUSED 127.0.0.1:6379"),
      ],
      "",
    )
    class ManyError extends AggregateError {}

    expect(safeLog.formatError(refused)).toBe(
      "AggregateError: connect ECONNREFUSED ::1:6379",
    )
    expect(safeLog.formatError(new ManyError([new Error("inner")], ""))).toBe(
      "ManyError: inner",
    )
    expect(
      safeLog.formatError(
        new AggregateError([new Error("redis://u:p@host down\nnow")], ""),
      ),
    ).toBe("AggregateError: redis://***@host down\\nnow")
  })

  test("formatError keeps the text of an error that has one, and of one without an inner error", () => {
    expect(
      safeLog.formatError(new AggregateError([new Error("inner")], "outer")),
    ).toBe("AggregateError: outer")
    expect(safeLog.formatError(new AggregateError([], ""))).toBe(
      "AggregateError",
    )
    expect(safeLog.formatError(new AggregateError([new Error("")], ""))).toBe(
      "AggregateError",
    )
    expect(safeLog.formatError(new Error(""))).toBe("Error")
  })

  test("formatError keeps the name that an error or its class sets", () => {
    class NamedError extends Error {
      constructor(message) {
        super(message)
        this.name = "Named"
      }
    }
    class ChildError extends NamedError {}
    class LabelledError extends Error {}
    LabelledError.prototype.name = "Labelled"
    class TextError extends Error {
      get name() {
        return "Text"
      }

      toString() {
        return `${this.name} [E1]: ${this.message}`
      }
    }
    class CodedError extends Error {
      toString() {
        return `${this.name} [E2]: ${this.message}`
      }
    }

    expect(safeLog.formatError(new NamedError("bad"))).toBe("Named: bad")
    expect(safeLog.formatError(new ChildError("bad"))).toBe("Named: bad")
    expect(safeLog.formatError(new LabelledError("bad"))).toBe("Labelled: bad")
    expect(safeLog.formatError(new TextError("bad"))).toBe("Text [E1]: bad")
    expect(safeLog.formatError(new CodedError("bad"))).toBe("Error [E2]: bad")
    expect(safeLog.formatError(new Error("bad"))).toBe("Error: bad")
  })

  test.each([
    ["a line feed", "first\nsecond", "first\\nsecond"],
    ["a carriage return", "first\r\nsecond", "first\\r\\nsecond"],
    ["a tab", "first\tsecond", "first\\tsecond"],
    [
      "a control character",
      "a\x00b\x1bc\x7fd\x85e",
      "a\\x00b\\x1bc\\x7fd\\x85e",
    ],
    ["a separator below U+0100", "a\xa0b", "a\\xa0b"],
    ["a format character below U+0100", "a\xadb", "a\\xadb"],
    ["a line separator", "a\u{2028}b\u{2029}c", "a\\u2028b\\u2029c"],
    ["a format character", "a\u{200b}b\u{feff}c", "a\\u200bb\\ufeffc"],
    ["a wide space", "a\u{3000}b", "a\\u3000b"],
    ["half of a surrogate pair", "a\ud800b", "a\\ud800b"],
    ["a private use character", "a\u{e000}b", "a\\ue000b"],
    ["a character past U+FFFF", "a\u{e0001}b", "a\\U000e0001b"],
    ["the last code point", "a\u{10ffff}b", "a\\U0010ffffb"],
  ])("formatError writes %s as an escape", (_, message, expected) => {
    expect(safeLog.formatError(message)).toBe(expected)
  })

  test("formatError keeps the space and every character that can be printed", () => {
    const text = "a b\\n c é 日本 \u{1f600} ~"

    expect(safeLog.formatError(text)).toBe(text)
  })

  test("formatError hides the credentials before it escapes", () => {
    expect(
      safeLog.formatError(
        new Error("redis://user:secret@host:6379\nredis down"),
      ),
    ).toBe("Error: redis://***@host:6379\\nredis down")
  })

  test("formatError does not throw for a value that cannot be shown", () => {
    const unreadable = {
      toString() {
        throw new Error("no text")
      },
    }
    const error = new Error("hidden")
    Object.defineProperty(error, "message", {
      get() {
        throw new Error("no message")
      },
    })

    expect(safeLog.formatError(unreadable)).toBe(
      "an error that cannot be shown (Object)",
    )
    expect(safeLog.formatError(error)).toBe(
      "an error that cannot be shown (Error)",
    )
  })

  test("formatError names the type of a value whose class cannot be read", () => {
    const closed = new Proxy(
      {},
      {
        get() {
          throw new Error("no property")
        },
      },
    )
    const nameless = Object.create(null, {
      constructor: { value: { name: "" } },
    })

    expect(safeLog.formatError(Object.create(null))).toBe(
      "an error that cannot be shown (object)",
    )
    expect(safeLog.formatError(closed)).toBe(
      "an error that cannot be shown (object)",
    )
    expect(safeLog.formatError(nameless)).toBe(
      "an error that cannot be shown (object)",
    )
  })

  test("formatError writes the class of a value that cannot be shown on one line", () => {
    const odd = Object.create(null, {
      constructor: { value: { name: "Odd\nClass" } },
    })

    expect(safeLog.formatError(odd)).toBe(
      "an error that cannot be shown (Odd\\nClass)",
    )
  })

  test("quote writes a value that can be printed as its JSON text", () => {
    for (const value of ["worker", "a b", 'say "hi"', "é 日本", "", 7, null]) {
      expect(safeLog.quote(value)).toBe(JSON.stringify(value))
    }
    expect(safeLog.quote("first\nsecond\ttab")).toBe('"first\\nsecond\\ttab"')
    expect(safeLog.quote(undefined)).toBe("undefined")
  })

  test("quote writes what JSON leaves in a text and what would break a line as an escape", () => {
    expect(safeLog.quote("a\u{2028}b\x85c")).toBe('"a\\u2028b\\x85c"')
    expect(safeLog.quote("a\u{2029}b\x7fc\xa0d")).toBe(
      '"a\\u2029b\\x7fc\\xa0d"',
    )
    expect(safeLog.quote(["a\u{2028}b"])).toBe('["a\\u2028b"]')
  })

  test.each([
    [undefined, false],
    ["", false],
    [" ", false],
    ["0", false],
    [" false\n", false],
    [" 1 ", true],
    ["false", false],
    ["FALSE", false],
    ["no", false],
    ["No", false],
    ["1", true],
    ["true", true],
    ["yes", true],
    ["anything", true],
  ])("verbose with HIREFIRE_VERBOSE set to %j is %j", (value, expected) => {
    if (value === undefined) delete process.env.HIREFIRE_VERBOSE
    else process.env.HIREFIRE_VERBOSE = value

    expect(safeLog.verbose()).toBe(expected)
  })
})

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
