import { createRequire } from "module"
import path = require("path")

// An app that is bundled into one ES module has no __filename.
const here = typeof __filename === "string" ? __filename : null

export function load(name: string): unknown {
  const from = origin(name) ?? requireFrom(here) ?? requireFrom(appIndex())
  if (from) return from(name)

  throw Object.assign(new Error(`Cannot find module '${name}'`), {
    code: "MODULE_NOT_FOUND",
  })
}

export function installed(name: string): boolean {
  return origin(name) !== null
}

function origin(name: string): NodeJS.Require | null {
  for (const file of [here, appIndex()]) {
    const from = requireFrom(file)
    if (!from) continue
    try {
      from.resolve(name)
      return from
    } catch {}
  }
  return null
}

function requireFrom(file: string | null): NodeJS.Require | null {
  if (!file) return null
  try {
    return createRequire(file)
  } catch {
    return null
  }
}

function appIndex(): string | null {
  try {
    return path.join(process.cwd(), "index.js")
  } catch {
    return null
  }
}
