import Env = require("./env")

const ONE_OFF_DYNOS = ["run", "release"]

export const Identity = {
  MAX_NAME_BYTES: 128,

  resolve(): string | null {
    return this.explicit() || this.herokuDyno() || this.renderService() || null
  },

  explicit(): string | null {
    return Env.get("HIREFIRE_SERVICE_NAME")
  },

  herokuDyno(): string | null {
    const dyno = Env.get("DYNO")
    if (!dyno) return null

    let name: string | undefined
    if (dyno.includes(".")) {
      name = dyno.split(".")[0]
    } else {
      name = dyno.replace(/-[A-Za-z0-9]+-[A-Za-z0-9]+$/, "")
    }
    return Env.clean(name)
  },

  renderService(): string | null {
    return Env.get("RENDER_SERVICE_NAME")
  },

  herokuConflict(): boolean {
    const explicit = this.explicit()
    const dyno = this.herokuDyno()
    return Boolean(
      explicit && dyno && explicit.toLowerCase() !== dyno.toLowerCase(),
    )
  },

  oneOff(): boolean {
    const name = this.herokuDyno()
    return name != null && ONE_OFF_DYNOS.includes(name.toLowerCase())
  },

  platformHttpRole(): boolean {
    return this.herokuWebProcess() || this.renderWebService()
  },

  herokuWebProcess(): boolean {
    const name = this.herokuDyno()
    return name != null && name.toLowerCase() === "web"
  },

  renderWebService(): boolean {
    const type = Env.get("RENDER_SERVICE_TYPE")
    return type != null && type.toLowerCase() === "web"
  },
}
