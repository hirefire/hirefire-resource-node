const fs = require("fs")
const path = require("path")
const ts = require("typescript")

const root = path.resolve(__dirname, "..", "..")
const TSC_INIT = {
  module: ts.ModuleKind.NodeNext,
  target: ts.ScriptTarget.ESNext,
  types: [],
  declaration: true,
  noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true,
  strict: true,
  verbatimModuleSyntax: true,
  isolatedModules: true,
  moduleDetection: ts.ModuleDetectionKind.Force,
  skipLibCheck: true,
}

function compile(source, options = {}) {
  fs.mkdirSync(path.join(root, "tmp"), { recursive: true })
  const app = fs.mkdtempSync(path.join(root, "tmp", "types-consumer-"))
  const file = path.join(app, "hirefire.ts")
  const client = path.join(app, "node_modules", "hirefire-resource")

  try {
    for (const entry of ["package.json", "dist"]) {
      fs.cpSync(path.join(root, entry), path.join(client, entry), {
        recursive: true,
      })
    }
    fs.writeFileSync(path.join(app, "package.json"), '{ "type": "module" }')
    fs.writeFileSync(file, source)

    return ts
      .getPreEmitDiagnostics(
        ts.createProgram([file], { ...TSC_INIT, ...options }),
      )
      .map(({ messageText }) =>
        ts.flattenDiagnosticMessageText(messageText, "\n"),
      )
  } finally {
    fs.rmSync(app, { recursive: true, force: true })
  }
}

module.exports = { compile }
