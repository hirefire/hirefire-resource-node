const Env = require("../dist/env")

const NAME = "HIREFIRE_ENV_TEST_VALUE"

describe("Env", () => {
  afterEach(() => {
    delete process.env[NAME]
  })

  test("get returns null when a variable is unset or blank", () => {
    expect(Env.get(NAME)).toBeNull()
    for (const value of ["", " ", "\t\n"]) {
      process.env[NAME] = value
      expect(Env.get(NAME)).toBeNull()
    }
  })

  test("get trims surrounding whitespace", () => {
    process.env[NAME] = "  web \n"
    expect(Env.get(NAME)).toBe("web")
  })

  test("clean trims a value and answers null for a missing or blank one", () => {
    expect(Env.clean(" web ")).toBe("web")
    expect(Env.clean(7)).toBe("7")
    expect(Env.clean(0)).toBe("0")
    expect(Env.clean(true)).toBe("true")
    expect(Env.clean(false)).toBe("false")
    expect(Env.clean("")).toBeNull()
    expect(Env.clean(" \t\n")).toBeNull()
    expect(Env.clean(null)).toBeNull()
    expect(Env.clean(undefined)).toBeNull()
  })

  test("clean answers null for objects, functions, and symbols without calling toString", () => {
    const throwing = {
      toString() {
        throw new Error("should not be called")
      },
    }
    expect(Env.clean({ toString: null })).toBeNull()
    expect(Env.clean(Object.create(null))).toBeNull()
    expect(Env.clean({})).toBeNull()
    expect(Env.clean(["web"])).toBeNull()
    expect(Env.clean(throwing)).toBeNull()
    expect(Env.clean(() => "web")).toBeNull()
    expect(Env.clean(Symbol("web"))).toBeNull()
  })

  test("turnedOff answers true for 0, false, and no in any case and with white space around them", () => {
    for (const value of ["0", "false", "no", "FALSE", " No ", "\tfalse\n"]) {
      expect(Env.turnedOff(value)).toBe(true)
    }
    for (const value of [
      undefined,
      null,
      "",
      " ",
      "1",
      "true",
      "yes",
      "off",
      "nope",
    ]) {
      expect(Env.turnedOff(value)).toBe(false)
    }
  })
})
