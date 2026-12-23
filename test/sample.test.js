const { coerceSample, formatSampleValue } = require("../dist/sample")

describe("sample", () => {
  test.each([
    [0, 0],
    [7, 7],
    [0.0, 0],
    [1.5, 1.5],
    [0n, 0],
    [42n, 42],
    [2n ** 64n, 18446744073709552000],
  ])(
    "a finite number or bigint of zero or more is a sample (%p)",
    (value, expected) => {
      expect(coerceSample(value)).toBe(expected)
    },
  )

  test.each([
    true,
    false,
    null,
    undefined,
    [1],
    {},
    -1,
    -0.5,
    -1n,
    NaN,
    Infinity,
    -Infinity,
    10n ** 400n,
  ])(
    "a value that is not a finite number of zero or more is no sample (%p)",
    (value) => {
      expect(coerceSample(value)).toBeNull()
    },
  )

  test.each([
    ["0", 0],
    [" 42\n", 42],
    ["\t7\r\n", 7],
    ["007", 7],
    ["010", 10],
    ["1.123", 1.123],
    ["1.50", 1.5],
    ["5.0", 5],
  ])(
    "a string that is a plain decimal number is that number (%p)",
    (text, expected) => {
      expect(coerceSample(text)).toBe(expected)
    },
  )

  test.each([
    "",
    " ",
    "-1",
    "+5",
    ".5",
    "5.",
    "1e3",
    "0x10",
    "1_000",
    "NaN",
    "Infinity",
    "inf",
    "5 jobs",
    "1 2",
    "\u0663",
    "\u00a05",
    "1" + "0".repeat(400),
    "1" + "0".repeat(400) + ".5",
  ])(
    "a string that is not a plain decimal number is no sample (%p)",
    (text) => {
      expect(coerceSample(text)).toBeNull()
    },
  )

  test("a rejected value is named with its type", () => {
    expect(formatSampleValue("many")).toBe('string("many")')
    expect(formatSampleValue(null)).toBe('null("null")')
    expect(formatSampleValue(-1)).toBe('number("-1")')
    expect(formatSampleValue(Infinity)).toBe('number("Infinity")')
    expect(formatSampleValue(NaN)).toBe('number("NaN")')
    expect(formatSampleValue(true)).toBe('boolean("true")')
    expect(formatSampleValue(undefined)).toBe('undefined("undefined")')
    expect(formatSampleValue(-5n)).toBe('bigint("-5")')
    expect(formatSampleValue("no\u{2028}pe\x85")).toBe(
      'string("no\\u2028pe\\x85")',
    )
  })

  test("a rejected value of 64 bytes is printed in full and a longer one is cut", () => {
    expect(formatSampleValue("a".repeat(64))).toBe(
      `string("${"a".repeat(64)}")`,
    )
    expect(formatSampleValue("a".repeat(65))).toBe(
      `string("${"a".repeat(64)}…")`,
    )
    expect(formatSampleValue("é".repeat(32))).toBe(
      `string("${"é".repeat(32)}")`,
    )
    expect(formatSampleValue("é".repeat(40))).toBe(
      `string("${"é".repeat(32)}…")`,
    )
    expect(formatSampleValue(10n ** 400n)).toBe(`bigint("1${"0".repeat(63)}…")`)
  })

  test("a cut inside a character of several bytes leaves a valid text", () => {
    expect(formatSampleValue("a" + "é".repeat(32))).toBe(
      `string("a${"é".repeat(31)}\u{FFFD}…")`,
    )
  })

  test("a rejected value hides URL credentials before truncating", () => {
    expect(formatSampleValue("redis://user:secret@host:6379/0")).toBe(
      'string("redis://***@host:6379/0")',
    )
    expect(
      formatSampleValue(
        `postgres://user:${"s".repeat(70)}@db.example.com:5432/app`,
      ),
    ).toBe('string("postgres://***@db.example.com:5432/app")')
    expect(
      formatSampleValue("postgres://db.example.com/app?password=secret"),
    ).toBe('string("postgres://db.example.com/app?***")')
    expect(
      formatSampleValue({
        toString() {
          return "rediss://:secret@redis.example:6380/0"
        },
      }),
    ).toBe('object("rediss://***@redis.example:6380/0")')
  })

  test("a value that cannot be printed is named by its type alone", () => {
    const unprintable = {
      toString() {
        throw new Error("no text")
      },
    }
    expect(formatSampleValue(unprintable)).toBe("object")
  })
})
