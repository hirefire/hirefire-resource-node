const path = require("path")
const ts = require("typescript")

const root = path.resolve(__dirname, "..")
const { config } = ts.readConfigFile(
  path.join(root, "tsconfig.json"),
  ts.sys.readFile,
)
const { fileNames, options } = ts.parseJsonConfigFileContent(
  config,
  ts.sys,
  root,
)
const program = ts.createProgram(fileNames, options)
const checker = program.getTypeChecker()

function declares(name) {
  const { parent } = name
  return (
    (ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isBindingElement(parent)) &&
    parent.name === name
  )
}

function loose(type) {
  const [element] = checker.isArrayType(type)
    ? checker.getTypeArguments(type)
    : [type]
  return Boolean(element.flags & ts.TypeFlags.Any)
}

function untyped(node) {
  const found = []
  if (node.kind === ts.SyntaxKind.AnyKeyword) {
    const { parent } = node
    found.push((ts.isArrayTypeNode(parent) ? parent.parent : parent).getText())
  } else if (
    ts.isIdentifier(node) &&
    declares(node) &&
    loose(checker.getTypeAtLocation(node))
  ) {
    found.push(node.parent.getText())
  }
  ts.forEachChild(node, (child) => {
    found.push(...untyped(child))
  })
  return found
}

describe("the source", () => {
  test("leaves nothing unchecked but what a framework or an app hands over", () => {
    const found = {}
    for (const file of fileNames) {
      const name = path.relative(path.join(root, "src"), file)
      if (name.startsWith(`middleware${path.sep}`)) continue

      const places = new Set(untyped(program.getSourceFile(file)))
      if (places.size > 0) found[name] = [...places]
    }

    expect(found).toEqual({
      "hirefire.ts": ["PromiseLike<any>"],
      "macro/pg_boss.ts": ["values: any[]", "rows: any[]"],
    })
  })
})
