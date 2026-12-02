const safeLog = require("../src/log")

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

  test("skips a logger that does not respond to the level", () => {
    expect(() => safeLog({}, "error", "boom")).not.toThrow()
  })

  test("safe with null logger", () => {
    expect(() => safeLog(null, "error", "boom")).not.toThrow()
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
  ])("formatError turns %j into %j", (message, expected) => {
    expect(safeLog.formatError(new Error(message))).toBe(expected)
  })

  test("formatError names the class of an error and prints any other value as text", () => {
    expect(safeLog.formatError(new TypeError("bad"))).toBe("TypeError: bad")
    expect(safeLog.formatError("redis://a:b@c down")).toBe("redis://***@c down")
    expect(safeLog.formatError(undefined)).toBe("undefined")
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
    ["a separator below U+0100", "a b", "a\\xa0b"],
    ["a format character below U+0100", "a­b", "a\\xadb"],
    ["a line separator", "a b c", "a\\u2028b\\u2029c"],
    ["a format character", "a​b﻿c", "a\\u200bb\\ufeffc"],
    ["a wide space", "a　b", "a\\u3000b"],
    ["half of a surrogate pair", "a\ud800b", "a\\ud800b"],
    ["a private use character", "ab", "a\\ue000b"],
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
      "an error that cannot be shown (object)",
    )
    expect(safeLog.formatError(Object.create(null))).toBe(
      "an error that cannot be shown (object)",
    )
    expect(safeLog.formatError(error)).toBe(
      "an error that cannot be shown (object)",
    )
  })

  test.each([
    [undefined, false],
    ["", false],
    ["0", false],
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
