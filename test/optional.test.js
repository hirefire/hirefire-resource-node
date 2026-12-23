const fs = require("fs")
const os = require("os")
const path = require("path")
const { execFileSync } = require("child_process")
const { load, installed } = require("../dist/optional")

const root = path.resolve(__dirname, "..")

function loadBundled(filename) {
  const source = fs.readFileSync(path.join(root, "dist", "optional.js"), "utf8")
  const mod = { exports: {} }
  const run = new Function(
    "exports",
    "require",
    "module",
    "__filename",
    "__dirname",
    source,
  )
  run(mod.exports, require, mod, filename, path.dirname(filename))
  return mod.exports
}

function loadFromEsModule() {
  const source = fs.readFileSync(path.join(root, "dist", "optional.js"), "utf8")
  const mod = { exports: {} }
  new Function("exports", "require", "module", source)(
    mod.exports,
    require,
    mod,
  )
  return mod.exports
}

function loadWithReplacedFilename(filename) {
  const realFile = path.join(root, "dist", "optional.js")
  const actual = jest.requireActual("module")
  let optional
  jest.isolateModules(() => {
    jest.doMock("module", () => ({
      ...actual,
      createRequire: (file) =>
        actual.createRequire(file === realFile ? filename : file),
    }))
    optional = require("../dist/optional")
  })
  jest.dontMock("module")
  return optional
}

describe("optional packages", () => {
  test("a package that the client can resolve is installed and loads", () => {
    expect(installed("nock")).toBe(true)
    expect(load("nock")).toBe(require("nock"))
  })

  test("a package that nothing can resolve is not installed, and loading it fails as a require does", () => {
    expect(installed("hirefire-no-such-package")).toBe(false)
    expect(() => load("hirefire-no-such-package")).toThrow(
      expect.objectContaining({ code: "MODULE_NOT_FOUND" }),
    )
  })

  test("a working directory that is gone leaves the packages that the client resolves", () => {
    jest.spyOn(process, "cwd").mockImplementation(() => {
      throw Object.assign(new Error("ENOENT: uv_cwd"), { code: "ENOENT" })
    })
    expect(installed("nock")).toBe(true)
    expect(installed("hirefire-no-such-package")).toBe(false)
  })

  test.each([
    "dist/optional.js",
    "[project]/node_modules/hirefire-resource/dist/optional.js",
  ])(
    "a non-absolute bundler filename %j falls back to the working directory and throws MODULE_NOT_FOUND when missing",
    (filename) => {
      for (const optional of [
        loadBundled(filename),
        loadWithReplacedFilename(filename),
      ]) {
        expect(optional.installed("nock")).toBe(true)
        expect(optional.load("nock")).toBe(require("nock"))
        expect(optional.installed("hirefire-no-such-package")).toBe(false)
        expect(() => optional.load("hirefire-no-such-package")).toThrow(
          expect.objectContaining({ code: "MODULE_NOT_FOUND" }),
        )
      }
    },
  )

  test("without a filename, as in a bundle that is one ES module, the working directory alone finds the packages", () => {
    const optional = loadFromEsModule()
    expect(optional.installed("nock")).toBe(true)
    expect(optional.load("nock")).toBe(require("nock"))

    jest.spyOn(process, "cwd").mockReturnValue(os.tmpdir())
    expect(optional.installed("nock")).toBe(false)
    expect(() => optional.load("nock")).toThrow(
      expect.objectContaining({ code: "MODULE_NOT_FOUND" }),
    )
  })

  test("a non-absolute bundler filename with a missing working directory reports packages absent and throws MODULE_NOT_FOUND", () => {
    jest.spyOn(process, "cwd").mockImplementation(() => {
      throw Object.assign(new Error("ENOENT: uv_cwd"), { code: "ENOENT" })
    })
    for (const optional of [
      loadBundled("dist/optional.js"),
      loadWithReplacedFilename("dist/optional.js"),
    ]) {
      expect(optional.installed("nock")).toBe(false)
      expect(optional.installed("hirefire-no-such-package")).toBe(false)
      expect(() => optional.load("hirefire-no-such-package")).toThrow(
        expect.objectContaining({ code: "MODULE_NOT_FOUND" }),
      )
    }
  })

  describe("in an install that keeps each package to its declared dependencies", () => {
    let scratch
    let app

    function fakePackage(directory, name) {
      fs.mkdirSync(directory, { recursive: true })
      fs.writeFileSync(
        path.join(directory, "package.json"),
        JSON.stringify({ name, version: "1.0.0", main: "index.js" }),
      )
      fs.writeFileSync(
        path.join(directory, "index.js"),
        `module.exports = { name: ${JSON.stringify(name)} }\n`,
      )
    }

    function probe(cwd) {
      const script = `
        const path = require("path")
        const home = ${JSON.stringify(path.join(scratch, "store", "client"))}
        const { Plan } = require(path.join(home, "dist", "plan"))
        const { load } = require(path.join(home, "dist", "optional"))
        let name = null
        try { name = load("bullmq").name } catch {}
        console.log(JSON.stringify({
          seen: Plan.ADAPTERS.bullmq.libraryLoaded(),
          race: Plan.anyLibraryLoaded(),
          name,
        }))
      `
      return JSON.parse(
        execFileSync(process.execPath, ["-e", script], {
          cwd,
          encoding: "utf8",
        }),
      )
    }

    beforeAll(() => {
      scratch = fs.mkdtempSync(
        path.join(fs.realpathSync(os.tmpdir()), "hirefire-strict-install-"),
      )
      const client = path.join(scratch, "store", "client")
      app = path.join(scratch, "apps", "web")
      fs.mkdirSync(client, { recursive: true })
      fs.cpSync(path.join(root, "dist"), path.join(client, "dist"), {
        recursive: true,
      })
      fs.copyFileSync(
        path.join(root, "package.json"),
        path.join(client, "package.json"),
      )
      fakePackage(path.join(app, "node_modules", "bullmq"), "bullmq")
      fakePackage(path.join(app, "node_modules", "ioredis"), "ioredis")
      fs.symlinkSync(
        client,
        path.join(app, "node_modules", "hirefire-resource"),
      )
    })

    afterAll(() => {
      fs.rmSync(scratch, { recursive: true, force: true })
    })

    test("a process that runs in the app finds the packages of the app", () => {
      expect(probe(app)).toEqual({ seen: true, race: true, name: "bullmq" })
    })

    test("a process that runs elsewhere does not", () => {
      expect(probe(scratch)).toEqual({ seen: false, race: false, name: null })
    })
  })
})
