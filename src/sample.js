function coerceSample(value) {
  const number = typeof value === "bigint" ? Number(value) : value
  return typeof number === "number" && Number.isFinite(number) && number >= 0
    ? number
    : null
}

function formatSampleValue(value) {
  try {
    const text = value === null ? "null" : typeof value
    let preview = String(value)
    if (Buffer.byteLength(preview) > 64) {
      preview = preview.slice(0, 64) + "…"
    }
    return `${text}(${JSON.stringify(preview)})`
  } catch {
    return typeof value
  }
}

module.exports = { coerceSample, formatSampleValue }
