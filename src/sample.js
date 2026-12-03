const { quote } = require("./log")

function coerceSample(value) {
  const number = typeof value === "bigint" ? Number(value) : value
  return typeof number === "number" && Number.isFinite(number) && number >= 0
    ? number
    : null
}

function formatSampleValue(value) {
  try {
    const text = value === null ? "null" : typeof value
    const whole = String(value)
    const bytes = Buffer.from(whole)
    const preview =
      bytes.length > 64 ? bytes.subarray(0, 64).toString() + "…" : whole
    return `${text}(${quote(preview)})`
  } catch {
    return typeof value
  }
}

module.exports = { coerceSample, formatSampleValue }
