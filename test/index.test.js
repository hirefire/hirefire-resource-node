const cluster = require("cluster")
const HireFire = require("../dist")
const Configuration = require("../dist/configuration")

describe("HireFire singleton", () => {
  afterEach(() => {
    jest.dontMock("../dist/version")
    jest.resetModules()
  })

  test("default configuration", () => {
    expect(HireFire.configuration).toBeInstanceOf(Configuration)
  })

  test("a second copy of the client in one process is the same client", () => {
    const listeners = cluster.listenerCount("fork")
    jest.resetModules()

    const copy = require("../dist")

    expect(copy).toBe(HireFire)
    expect(cluster.listenerCount("fork")).toBe(listeners)
  })

  test("a copy of another version is a client of its own", () => {
    const before = new Set(cluster.listeners("fork"))
    jest.resetModules()
    jest.doMock("../dist/version", () => ({ VERSION: "0.0.0-other" }))

    try {
      const other = require("../dist")

      expect(other).not.toBe(HireFire)
      expect(other.configuration).not.toBe(HireFire.configuration)
      expect(require("../dist")).toBe(other)
    } finally {
      delete globalThis[Symbol.for("hirefire-resource@0.0.0-other")]
      for (const listener of cluster.listeners("fork")) {
        if (!before.has(listener)) cluster.off("fork", listener)
      }
    }
  })

  test("the client listens for the first fork of its process", () => {
    expect(cluster.listenerCount("fork")).toBeGreaterThanOrEqual(1)
  })
})
