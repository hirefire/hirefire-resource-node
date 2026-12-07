const { capture } = require("./support")
const Configuration = require("../src/configuration")
const Dispatcher = require("../src/dispatcher")
const MetricsBuffer = require("../src/buffer")

describe("Configuration", () => {
  test("warns once about a data url that sends the token in clear text", () => {
    const config = new Configuration()
    config.logger = { warn: jest.fn() }
    config._warnPlainHttpDataUrlOnce("metrics.example")
    config._warnPlainHttpDataUrlOnce("metrics.example")

    expect(config.logger.warn.mock.calls).toEqual([
      [
        "[HireFire] HIREFIRE_DATA_URL uses http, so the HireFire token is sent to metrics.example in clear text. Use an https URL.",
      ],
    ])
  })

  test("a token set in code does not show when the client is inspected", () => {
    const util = require("util")
    const HireFire = require("../src")
    HireFire.configuration.token = "code-secret-token"

    expect(HireFire.configuration.token).toBe("code-secret-token")
    expect(
      util.inspect(HireFire, { depth: Infinity, showHidden: true }),
    ).not.toContain("code-secret-token")
    expect(
      Object.values(HireFire.configuration).some(
        (value) => value === "code-secret-token",
      ),
    ).toBe(false)
  })

  let config

  beforeEach(() => {
    config = new Configuration()
    config.logger = { info() {}, warn() {}, error() {} }
  })

  test("default logger points to console", () => {
    expect(new Configuration().logger).toBe(console)
  })

  test("can set logger", () => {
    const custom = { info() {} }
    config.logger = custom
    expect(config.logger).toBe(custom)
  })

  test("job queues default to empty", () => {
    expect(config.jobQueues.any()).toBe(false)
  })

  test("dyno bare web is noop", () => {
    config.dyno("web")
    expect(config.rqtEnabled).toBe(false)
    expect(config.jobQueues.any()).toBe(false)
  })

  test("dyno bare web is case insensitive noop", () => {
    config.dyno("Web")
    expect(config.rqtEnabled).toBe(false)
  })

  test("dyno bare web warns once", () => {
    const warn = jest.fn()
    config.logger = { info() {}, warn, error() {} }
    config.dyno("web")
    config.dyno("Web")
    expect(
      warn.mock.calls.filter((c) =>
        String(c[0]).includes('config.dyno("web") is deprecated'),
      ).length,
    ).toBe(1)
    expect(String(warn.mock.calls[0][0])).toMatch(/You can remove/)
    expect(String(warn.mock.calls[0][0])).toMatch(/does nothing/)
  })

  test("dyno with a function configures a job queue", async () => {
    config.dyno("worker", () => 1.23)
    config.dyno("mailer", () => 2.46)
    const workers = [...config.jobQueues]
    expect(workers.map((w) => w.name)).toEqual(["worker", "mailer"])
    expect(await workers[0].sample()).toBe(1.23)
    expect(await workers[1].sample()).toBe(2.46)
  })

  test("dyno without function raises for a non web name", () => {
    let message
    try {
      config.dyno("worker")
    } catch (error) {
      expect(error).toBeInstanceOf(Configuration.MissingSamplerError)
      message = error.message
    }
    expect(message).toMatch(/middleware traffic\. CPU is always-on/)
    expect(message).not.toMatch(/;/)
  })

  test("dyno rejects non-function second arg", () => {
    expect(() => config.dyno("worker", { tracking: "cpu" })).toThrow(TypeError)
    expect(() => config.dyno("web", "nope")).toThrow(TypeError)
    expect(() => config.dyno("worker", {})).toThrow(TypeError)
  })

  test("dyno rejects more than two arguments", () => {
    expect(() => config.dyno("worker", () => 1, true)).toThrow(TypeError)
  })

  test("empty name raises", () => {
    expect(() => config.dyno(null)).toThrow(TypeError)
    expect(() => config.dyno("")).toThrow(TypeError)
    expect(() => config.dyno("   ")).toThrow(TypeError)
  })

  test("dyno accepts hyphenated name", () => {
    config.dyno("worker-latency", () => 1.5)
    config.dyno("worker-size", () => 2)
    expect(config.jobQueues.findByName("worker-latency").name).toBe(
      "worker-latency",
    )
    expect(config.jobQueues.findByName("worker-size").name).toBe("worker-size")
  })

  test("dyno strips name whitespace", () => {
    config.dyno("  worker  ", () => 1)
    expect(config.jobQueues.findByName("worker").name).toBe("worker")
  })

  test("dyno rejects name over max bytes", () => {
    const tooLong = "w".repeat(129)
    expect(() => config.dyno(tooLong, () => 1)).toThrow(/128/)
  })

  test("dyno name limit counts utf8 bytes", () => {
    const accepted = "é".repeat(64)
    const tooLong = "é".repeat(65)

    config.dyno(accepted, () => 1)
    expect([...config.jobQueues][0].name).toBe(accepted)
    expect(() => config.dyno(tooLong, () => 1)).toThrow(/128/)
  })

  test("duplicate job queue raises", () => {
    config.dyno("worker", () => 1)
    expect(() => config.dyno("worker", () => 2)).toThrow(
      Configuration.DuplicateDynoError,
    )
  })

  test("duplicate name guard is case insensitive", () => {
    config.dyno("worker", () => 1)
    expect(() => config.dyno("Worker", () => 2)).toThrow(
      Configuration.DuplicateDynoError,
    )
  })

  test("bare web then job queue under web", () => {
    config.dyno("web")
    config.dyno("web", () => 1)
    expect([...config.jobQueues].map((w) => w.name)).toEqual(["web"])
  })

  test("canonical name preserves first seen casing", () => {
    config.dyno("Web", () => 1)
    expect([...config.jobQueues][0].name).toBe("Web")
  })

  test("rejected registration does not reserve name", () => {
    expect(() => config.dyno("worker")).toThrow(
      Configuration.MissingSamplerError,
    )
    config.dyno("worker", () => 1)
    expect(config.jobQueues.findByName("worker").name).toBe("worker")
  })

  test("http name not forced by bare web", () => {
    config.dyno("web")
    expect(config.httpName).toBeNull()
  })

  test("http name null without explicit or identity", () => {
    expect(config.httpName).toBeNull()
  })

  test("http name uses identity when unconfigured", () => {
    process.env.DYNO = "api.1"
    expect(config.httpName).toBe("api")
  })

  test("dispatcher returns instance", () => {
    expect(config.dispatcher).toBeInstanceOf(Dispatcher)
  })

  test("dispatcher is memoized", () => {
    expect(config.dispatcher).toBe(config.dispatcher)
  })

  test("buffer returns instance", () => {
    expect(config.buffer).toBeInstanceOf(MetricsBuffer)
  })

  test("buffer is memoized", () => {
    expect(config.buffer).toBe(config.buffer)
  })

  test("always on cpu when identity resolves", () => {
    process.env.DYNO = "worker.1"
    expect(config.activeCpuSources().map((c) => c.name)).toEqual(["worker"])
  })

  test("cpu disabled when identity unresolved", () => {
    expect(config.activeCpuSources()).toEqual([])
  })

  test("cpu disabled logs once when identity unresolved", () => {
    const warn = jest.fn()
    config.logger = { info() {}, warn, error() {} }
    config.activeCpuSources()
    config.activeCpuSources()
    expect(
      warn.mock.calls.filter((c) =>
        String(c[0]).includes("CPU metrics disabled"),
      ).length,
    ).toBe(1)
  })

  test("token whitespace only is treated as absent", () => {
    process.env.HIREFIRE_TOKEN = "   "
    expect(config.token).toBeNull()
    config.token = "  \t  "
    expect(config.token).toBeNull()
  })

  test("token strips surrounding whitespace", () => {
    config.token = "  abc  "
    expect(config.token).toBe("abc")
  })

  test("token strips surrounding whitespace from env only path", () => {
    process.env.HIREFIRE_TOKEN = "  abc  "
    expect(config.token).toBe("abc")
  })

  test("rqt enabled for heroku web process without explicit web", () => {
    process.env.DYNO = "web.1"
    expect(config.rqtEnabled).toBe(true)
  })

  test("rqt enabled after middleware marks http active", () => {
    process.env.HIREFIRE_SERVICE_NAME = "api"
    config.markHttpActive()
    expect(config.rqtEnabled).toBe(true)
  })

  test("bare web does not arm rqt", () => {
    config.dyno("web")
    expect(config.rqtEnabled).toBe(false)
  })

  test("rqt not enabled by explicit service name web on worker dyno", () => {
    process.env.HIREFIRE_SERVICE_NAME = "web"
    process.env.DYNO = "worker.1"
    expect(config.rqtEnabled).toBe(false)
  })

  test("http source always on under identity", () => {
    process.env.DYNO = "api.1"
    process.env.HIREFIRE_TOKEN = "t"
    config.markHttpActive()
    const source = config.httpSource
    expect(source.name).toBe("api")
    source.sample(5)
    expect(config.buffer.flush().api.rqt).toBeDefined()
  })

  test("http source rebuilds when identity name changes", () => {
    process.env.DYNO = "api.1"
    const first = config.httpSource
    process.env.DYNO = "other.1"
    const second = config.httpSource
    expect(first).not.toBe(second)
    expect(second.name).toBe("other")
  })

  test("soft identity over max bytes disables http and cpu and warns once", () => {
    const error = jest.fn()
    config.logger = { info() {}, warn() {}, error }
    process.env.HIREFIRE_SERVICE_NAME = "x".repeat(129)
    expect(config.httpName).toBeNull()
    expect(config.httpSource).toBeNull()
    expect(config.activeCpuSources()).toEqual([])
    expect(
      error.mock.calls.some((c) => String(c[0]).includes("exceeds 128")),
    ).toBe(true)
  })

  test("heroku config var conflict is warned", () => {
    process.env.DYNO = "worker.1"
    process.env.HIREFIRE_SERVICE_NAME = "web"
    const warn = jest.fn()
    config.logger = { info() {}, warn, error() {} }
    config.activeCpuSources()
    expect(warn.mock.calls.some((c) => String(c[0]).includes("app-wide"))).toBe(
      true,
    )
  })

  test("heroku config var conflict warned only once", () => {
    process.env.DYNO = "worker.1"
    process.env.HIREFIRE_SERVICE_NAME = "web"
    const warn = jest.fn()
    config.logger = { info() {}, warn, error() {} }

    config.dyno("web")
    config.activeCpuSources()
    config.httpName

    expect(
      warn.mock.calls.filter((c) => String(c[0]).includes("app-wide")).length,
    ).toBe(1)
  })

  describe("dispatchThread", () => {
    test("is on when neither the code nor the variable sets it", () => {
      expect(config.dispatchThread).toBe(true)
    })

    test("is off when the variable reads 0, false, or no, and on for any other value", () => {
      for (const value of ["false", "0", "no", " FALSE "]) {
        process.env.HIREFIRE_DISPATCH_THREAD = value
        expect(config.dispatchThread).toBe(false)
      }
      for (const value of ["true", "1", "yes", "", " "]) {
        process.env.HIREFIRE_DISPATCH_THREAD = value
        expect(config.dispatchThread).toBe(true)
      }
    })

    test("set in code wins over the variable either way", () => {
      process.env.HIREFIRE_DISPATCH_THREAD = "true"
      config.dispatchThread = false
      expect(config.dispatchThread).toBe(false)

      process.env.HIREFIRE_DISPATCH_THREAD = "false"
      config.dispatchThread = true
      expect(config.dispatchThread).toBe(true)
    })

    test("set to null or undefined in code goes back to the variable", () => {
      process.env.HIREFIRE_DISPATCH_THREAD = "false"
      config.dispatchThread = true
      config.dispatchThread = null
      expect(config.dispatchThread).toBe(false)

      config.dispatchThread = true
      config.dispatchThread = undefined
      expect(config.dispatchThread).toBe(false)
    })

    test("refuses a value that is not true, false, or null, and keeps the one before", () => {
      config.dispatchThread = false
      for (const value of ["false", 0, 1, {}]) {
        expect(() => {
          config.dispatchThread = value
        }).toThrow(TypeError)
      }
      expect(() => {
        config.dispatchThread = "false"
      }).toThrow(
        'Invalid value "false" for config.dispatchThread. Pass true, false, or null.',
      )
      expect(config.dispatchThread).toBe(false)
    })
  })

  test("token defaults to env", () => {
    process.env.HIREFIRE_TOKEN = "from-env"
    expect(config.token).toBe("from-env")
  })

  test("token can be overridden", () => {
    process.env.HIREFIRE_TOKEN = "from-env"
    config.token = "custom-token"
    expect(config.token).toBe("custom-token")
  })

  test("token empty string is treated as absent", () => {
    process.env.HIREFIRE_TOKEN = "from-env"
    config.token = ""
    expect(config.token).toBeNull()
  })

  test("token null falls back to env", () => {
    process.env.HIREFIRE_TOKEN = "from-env"
    config.token = "x"
    config.token = null
    expect(config.token).toBe("from-env")
  })

  test("no http name and no http source when armed but identity unresolved", () => {
    config.markHttpActive()
    expect(config.rqtEnabled).toBe(true)
    expect(config.httpName).toBeNull()
    expect(config.httpSource).toBeNull()
  })

  test("unresolved armed rqt identity warns once", () => {
    process.env.HIREFIRE_TOKEN = "t"
    const warn = jest.fn()
    config.logger = { info() {}, warn, error() {} }
    config.markHttpActive()

    expect(config.httpSource).toBeNull()
    expect(config.httpSource).toBeNull()

    expect(
      warn.mock.calls.filter((c) =>
        String(c[0]).includes("Request queue time samples dropped"),
      ),
    ).toHaveLength(1)
  })

  test("rqt enabled for render web service type", () => {
    process.env.RENDER_SERVICE_NAME = "api"
    process.env.RENDER_SERVICE_TYPE = "web"
    expect(config.rqtEnabled).toBe(true)
    expect(config.httpName).toBe("api")
  })

  test("rqt not enabled for render worker without traffic", () => {
    process.env.RENDER_SERVICE_NAME = "worker"
    process.env.RENDER_SERVICE_TYPE = "worker"
    expect(config.rqtEnabled).toBe(false)
  })

  test("rqt not enabled for non http identity without explicit web", () => {
    process.env.HIREFIRE_SERVICE_NAME = "clock"
    expect(config.rqtEnabled).toBe(false)
  })

  describe("what it says", () => {
    let lines

    beforeEach(() => {
      lines = capture(config)
    })

    test("about a third argument of dyno", () => {
      expect(() => config.dyno("worker", () => 1, {})).toThrow(
        new TypeError(
          "config.dyno accepts at most two arguments (name, sampler).",
        ),
      )
    })

    test("handles Symbol and null-prototype inputs in error formatting", () => {
      expect(() => config.dyno(Symbol("x"), () => 1)).toThrow(
        new TypeError(
          "config.dyno requires a dyno name as its first argument (got Symbol(x)).",
        ),
      )
      expect(() => config.dyno(Object.create(null), () => 1)).toThrow(
        new TypeError(
          "config.dyno requires a dyno name as its first argument (got [Object: null prototype]).",
        ),
      )
      expect(() => {
        config.dispatchThread = Symbol("off")
      }).toThrow(
        new TypeError(
          "Invalid value Symbol(off) for config.dispatchThread. Pass true, false, or null.",
        ),
      )
      expect(() => {
        config.dispatchThread = Object.create(null)
      }).toThrow(
        new TypeError(
          "Invalid value [Object: null prototype] for config.dispatchThread. Pass true, false, or null.",
        ),
      )
    })

    test.each([
      ["nope", '"nope"'],
      [42, "42"],
      [{}, "[object Object]"],
    ])("about a sampler of %p", (sampler, shown) => {
      expect(() => config.dyno("worker", sampler)).toThrow(
        new TypeError(
          `Invalid sampler ${shown} for config.dyno. Pass a function for job-queue metrics.`,
        ),
      )
    })

    test.each([
      [undefined, "undefined"],
      [null, "null"],
      ["", '""'],
      ["  ", '"  "'],
    ])("about a dyno name of %p", (name, shown) => {
      expect(() => config.dyno(name, () => 1)).toThrow(
        new TypeError(
          `config.dyno requires a dyno name as its first argument (got ${shown}).`,
        ),
      )
    })

    test("about a dyno name over the limit", () => {
      expect(() => config.dyno("x".repeat(129), () => 1)).toThrow(
        new TypeError("config.dyno name exceeds 128 bytes (got 129)."),
      )
    })

    test("about a dyno without a sampler", () => {
      const error = (() => {
        try {
          config.dyno("worker")
        } catch (raised) {
          return raised
        }
      })()

      expect(error).toBeInstanceOf(Configuration.MissingSamplerError)
      expect(error.name).toBe("MissingSamplerError")
      expect(error.message).toBe(
        'config.dyno("worker") could not be resolved: it needs a sampler function ' +
          "(job-queue metrics). Request queue time is always-on via platform web role or " +
          "middleware traffic. CPU is always-on when process identity resolves. " +
          'Bare config.dyno("web") is a no-op and can be removed.',
      )
    })

    test("about a second sampler for a dyno", () => {
      config.dyno("worker", () => 1)
      const error = (() => {
        try {
          config.dyno("Worker", () => 2)
        } catch (raised) {
          return raised
        }
      })()

      expect(error).toBeInstanceOf(Configuration.DuplicateDynoError)
      expect(error.name).toBe("DuplicateDynoError")
      expect(error.message).toBe(
        'Duplicate declaration for "Worker". Each dyno name takes one sampler.',
      )
    })

    test("about a bare web dyno, once", () => {
      config.dyno("web")
      config.dyno("WEB")

      expect(lines).toEqual([
        [
          "warn",
          '[HireFire] config.dyno("web") is deprecated. It does nothing. ' +
            "Request queue time is sampled automatically from HTTP traffic. You can remove this " +
            "line. Leaving it does not break anything.",
        ],
      ])
    })

    test("about a process without a name, once per kind of metric", () => {
      config.httpSource
      config.httpSource
      config.activeCpuSources()
      config.activeCpuSources()

      expect(lines).toEqual([
        [
          "warn",
          "[HireFire] Request queue time samples dropped: process identity " +
            "is unresolved. Set HIREFIRE_SERVICE_NAME or DYNO.",
        ],
        [
          "warn",
          "[HireFire] CPU metrics disabled: process identity is unresolved. " +
            "Set HIREFIRE_SERVICE_NAME or DYNO.",
        ],
      ])
    })

    test("about a process name over the limit, once, and not about one of exactly the limit", () => {
      process.env.HIREFIRE_SERVICE_NAME = "x".repeat(128)
      expect(config.httpName).toBe("x".repeat(128))
      expect(lines).toEqual([])

      process.env.HIREFIRE_SERVICE_NAME = "x".repeat(129)
      expect(config.httpName).toBeNull()
      expect(config.httpName).toBeNull()
      expect(lines).toEqual([
        [
          "error",
          "[HireFire] Process identity exceeds 128 bytes (129). " +
            "Metrics under this identity are disabled until the name is shortened.",
        ],
      ])
    })

    test("about a service name that differs from the dyno, once", () => {
      process.env.HIREFIRE_SERVICE_NAME = "api"
      process.env.DYNO = "web.1"

      expect(config.httpName).toBe("api")
      expect(config.httpName).toBe("api")
      expect(lines).toEqual([
        [
          "warn",
          "[HireFire] HIREFIRE_SERVICE_NAME (api) does not " +
            "match the Heroku DYNO prefix (web). Heroku config vars " +
            "are app-wide, so this makes every dyno identify as the same name. Set it inline per " +
            "process in the Procfile, or unset it to use automatic detection.",
        ],
      ])
    })
  })
})
