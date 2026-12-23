import fs = require("fs")
import os = require("os")
import Env = require("../../env")

export const Usage = {
  CGROUP_V2_USAGE: "/sys/fs/cgroup/cpu.stat",
  CGROUP_V1_USAGE: "/sys/fs/cgroup/cpuacct/cpuacct.usage",
  CGROUP_V2_QUOTA: "/sys/fs/cgroup/cpu.max",
  CGROUP_V1_QUOTA: "/sys/fs/cgroup/cpu/cpu.cfs_quota_us",
  CGROUP_V1_PERIOD: "/sys/fs/cgroup/cpu/cpu.cfs_period_us",
  CEDAR_MEMORY_LIMIT: "/sys/fs/cgroup/memory/memory.limit_in_bytes",
  PROC_DIR: "/proc",

  CLOCK_TICKS: 100,

  CEDAR_SHARED_ENTITLEMENTS: {
    536870912: 1.0,
    1073741824: 2.0,
  } as Record<number, number>,

  reading(): { seconds: number | null; source: string | null } {
    const sources: [string, () => number | null][] = [
      ["cgroupV2", () => this.cgroupV2Seconds()],
      ["cgroupV1", () => this.cgroupV1Seconds()],
      ["proc", () => this.procNamespaceSeconds()],
      ["process", () => this.processSeconds()],
    ]
    for (const [source, read] of sources) {
      const seconds = read()
      if (seconds !== null) return { seconds, source }
    }
    return { seconds: null, source: null }
  },

  cgroupV2Seconds(): number | null {
    const content = this.read(this.CGROUP_V2_USAGE)
    if (!content) return null

    const line = content.split("\n").find((l) => l.startsWith("usage_usec"))
    if (!line) return null

    const usec = parseInt(line.trim().split(/\s+/).pop()!, 10)
    return Number.isFinite(usec) ? usec / 1000000.0 : null
  },

  cgroupV1Seconds(): number | null {
    const ns = parseFloat(this.read(this.CGROUP_V1_USAGE) ?? "")
    return Number.isFinite(ns) ? ns / 1000000000.0 : null
  },

  procNamespaceSeconds(): number | null {
    let ticks = 0
    let counted = false
    this.procStatPaths().forEach((path) => {
      const content = this.read(path)
      if (!content) return
      const t = this.statTicks(content)
      if (t === null) return
      ticks += t
      counted = true
    })

    return counted ? ticks / this.CLOCK_TICKS : null
  },

  procStatPaths(): string[] {
    let entries: string[]
    try {
      entries = fs.readdirSync(this.PROC_DIR)
    } catch {
      return []
    }
    return entries
      .filter((entry) => /^[0-9]+$/.test(entry))
      .map((entry) => `${this.PROC_DIR}/${entry}/stat`)
  },

  statTicks(content: string): number | null {
    const close = content.lastIndexOf(")")
    if (close === -1) return null

    const fields = content
      .slice(close + 1)
      .trim()
      .split(/\s+/)

    const ticks = fields.slice(11, 15).map((field) => parseInt(field, 10))
    return ticks.length === 4 && ticks.every(Number.isFinite)
      ? ticks.reduce((sum, tick) => sum + tick, 0)
      : null
  },

  processSeconds(): number | null {
    try {
      const { user, system } = process.cpuUsage()
      return (user + system) / 1000000.0
    } catch {
      return null
    }
  },

  availableCpus(): number {
    return (
      this.cgroupV2Quota() ??
      this.cgroupV1Quota() ??
      this.herokuEntitlement() ??
      this.renderEntitlement() ??
      this.processorCount()
    )
  },

  cgroupV2Quota(): number | null {
    const value = this.read(this.CGROUP_V2_QUOTA)
    if (!value) return null

    const [quota, period] = value.split(/\s+/).map((part) => this.number(part))
    return quota && period && quota > 0 && period > 0 ? quota / period : null
  },

  cgroupV1Quota(): number | null {
    const quota = this.number(this.read(this.CGROUP_V1_QUOTA))
    const period = this.number(this.read(this.CGROUP_V1_PERIOD))
    return quota && period && quota > 0 && period > 0 ? quota / period : null
  },

  herokuEntitlement(): number | null {
    if (!Env.get("DYNO")) return null

    const limit = parseInt(this.read(this.CEDAR_MEMORY_LIMIT) ?? "", 10)
    return this.CEDAR_SHARED_ENTITLEMENTS[limit] ?? null
  },

  renderEntitlement(): number | null {
    if (!Env.get("RENDER")) return null

    const count = Number(process.env.RENDER_CPU_COUNT)
    return Number.isFinite(count) && count > 0 ? count : null
  },

  processorCount(): number {
    return os.availableParallelism()
  },

  number(value: string | null): number | null {
    const parsed = Number.parseFloat(value ?? "")
    return Number.isFinite(parsed) ? parsed : null
  },

  read(path: string): string | null {
    try {
      return fs.readFileSync(path, "utf8").trim()
    } catch {
      return null
    }
  },
}
