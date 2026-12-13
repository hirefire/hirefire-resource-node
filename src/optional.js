const { createRequire } = require("module")
const path = require("path")

function load(name) {
  const from =
    origin(name) ?? requireFrom(__filename) ?? requireFrom(appIndex())
  if (from) return from(name)

  throw Object.assign(new Error(`Cannot find module '${name}'`), {
    code: "MODULE_NOT_FOUND",
  })
}

function installed(name) {
  return origin(name) !== null
}

function origin(name) {
  for (const file of [__filename, appIndex()]) {
    const from = requireFrom(file)
    if (!from) continue
    try {
      from.resolve(name)
      return from
    } catch {}
  }
  return null
}

function requireFrom(file) {
  if (!file) return null
  try {
    return createRequire(file)
  } catch {
    return null
  }
}

function appIndex() {
  try {
    return path.join(process.cwd(), "index.js")
  } catch {
    return null
  }
}

module.exports = { load, installed }
