function get(name) {
  return clean(process.env[name])
}

function clean(value) {
  if (
    typeof value !== "string" &&
    typeof value !== "number" &&
    typeof value !== "boolean"
  ) {
    return null
  }
  const stripped = String(value).trim()
  return stripped.length > 0 ? stripped : null
}

function turnedOff(value) {
  const word = clean(value)?.toLowerCase()
  return word != null && ["0", "false", "no"].includes(word)
}

module.exports = { get, clean, turnedOff }
