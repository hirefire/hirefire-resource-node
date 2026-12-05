// Reproduces a web process whose event loop blocks for seconds under a burst
// of requests, and measures what the server would have read.
// node run.js <client tree> <label> [connections=20] [sleep=3] [seconds=45]
const { spawn } = require("child_process")
const fs = require("fs")
const http = require("http")
const path = require("path")

const [
  tree,
  label,
  connections = "20",
  sleep = "3",
  seconds = "45",
  kind = "sleep",
] = process.argv.slice(2)
const ServerProcess = require("../../lib/server_process")
const { runDirectory } = require("../../lib/paths")
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const rss = (pid) => {
  try {
    return (
      Number(
        fs
          .readFileSync(`/proc/${pid}/status`, "utf8")
          .match(/VmRSS:\s+(\d+)/)[1],
      ) / 1024
    )
  } catch {
    return null
  }
}
const get = (port, url, agent) =>
  new Promise((resolve) => {
    const req = http.get(
      {
        host: "127.0.0.1",
        port,
        path: url,
        agent,
        headers: { "X-Request-Start": String(Date.now()) },
      },
      (res) => {
        let body = ""
        res.on("data", (d) => (body += d))
        res.on("end", () => resolve({ status: res.statusCode, body }))
      },
    )
    req.on("error", (error) => resolve({ error }))
  })

async function main() {
  const server = await ServerProcess.start()
  const port = 20000 + Math.floor(Math.random() * 20000)
  const app = spawn(process.execPath, [path.join(__dirname, "app.js"), tree], {
    env: {
      ...process.env,
      PORT: String(port),
      HIREFIRE_TOKEN: "local-token",
      HIREFIRE_DATA_URL: server.url,
      DYNO: "web.1",
    },
    stdio: ["ignore", "pipe", "inherit"],
  })
  let out = ""
  app.stdout.on("data", (d) => (out += d))
  app.on("exit", (code) => {
    if (!out.includes("listening")) {
      console.log(`${label}: the app exited with ${code} before it listened`)
      process.exit(1)
    }
  })
  while (!out.includes("listening")) await wait(20)

  const memory = []
  const sampler = setInterval(
    () => memory.push([Date.now(), rss(app.pid)]),
    250,
  )
  const t0 = Date.now()
  const firstRequestAt = Date.now()
  await get(port, "/")
  await wait(15000)
  const idle = JSON.parse((await get(port, "/memory")).body)
  const idleRss = rss(app.pid)

  const loadStart = Date.now()
  const loadEnd = loadStart + Number(seconds) * 1000
  let done = 0
  const agent = new http.Agent({
    keepAlive: true,
    maxSockets: Number(connections),
  })
  await Promise.all(
    Array.from({ length: Number(connections) }, async () => {
      while (Date.now() < loadEnd) {
        const r = await get(port, `/?${kind}=${sleep}`, agent)
        if (r.status === 200) done += 1
      }
    }),
  )
  const drainedAt = Date.now()
  await wait(15000)
  const after = JSON.parse((await get(port, "/memory")).body)
  clearInterval(sampler)
  const stopAt = Date.now()
  app.kill("SIGTERM")
  await new Promise((r) => app.on("exit", r))
  const exitMs = Date.now() - stopAt

  const requests = await server.requests(0, true)
  await server.stop()
  agent.destroy()

  const ingests = requests.filter((r) => r.path === "/metrics/ingest")
  const leaves = []
  for (const r of ingests) {
    let entries
    try {
      entries = JSON.parse(r.body)
    } catch {
      continue
    }
    for (const entry of entries) {
      for (const [strategy, values] of Object.entries(entry.metrics || {})) {
        for (const second of Object.keys(values))
          leaves.push({
            strategy,
            ts: Number(second) * 1000,
            at: r.at,
            value: values[second],
          })
      }
    }
  }
  const rqt = leaves.filter((l) => l.strategy === "rqt")
  // The checkup at time t reads values measured in [t - 10 s, t] that arrived by t
  // and were no older than 60 s when they arrived.
  const count = (l) => (Array.isArray(l.value) ? l.value[1] || 0 : 1)
  // value: some leaf with a count above zero; zero: only empty seconds; none: nothing.
  const read = (t, strategy) => {
    const found = leaves.filter(
      (l) =>
        l.strategy === strategy &&
        l.ts >= t - 10000 &&
        l.ts <= t &&
        l.at <= t &&
        l.at - l.ts <= 60000,
    )
    if (found.length === 0) return "none"
    return found.some((l) => count(l) > 0) ? "value" : "zero"
  }
  const window = []
  for (let t = loadStart + 10000; t <= drainedAt; t += 1000) window.push(t)
  const summary = (strategy) => {
    const results = window.map((t) => read(t, strategy))
    let longest = 0
    let run = 0
    for (const r of results) {
      run = r === "value" ? 0 : run + 1
      longest = Math.max(longest, run)
    }
    const n = (k) => results.filter((r) => r === k).length
    return `of ${results.length}: value ${n("value")}, zero ${n(
      "zero",
    )}, nothing ${n("none")}; longest stretch without a value ${longest} s`
  }
  const after15 = (strategy) => {
    const results = []
    for (let t = drainedAt + 1000; t <= drainedAt + 15000; t += 1000)
      results.push(read(t, strategy))
    const n = (k) => results.filter((r) => r === k).length
    return `value ${n("value")}, zero ${n("zero")}, nothing ${n("none")}`
  }
  const during = ingests
    .filter((r) => r.at >= loadStart && r.at <= drainedAt)
    .map((r) => r.at)
  const edges = [loadStart, ...during, drainedAt]
  let maxGap = 0
  for (let i = 1; i < edges.length; i++)
    maxGap = Math.max(maxGap, edges[i] - edges[i - 1])
  const firstIngest = ingests.find((r) => r.at >= firstRequestAt)
  const loadRss = memory
    .filter(([t]) => t >= loadStart && t <= drainedAt)
    .map(([, v]) => v)
  const lags = rqt
    .filter((l) => l.ts >= loadStart && l.ts <= drainedAt)
    .map((l) => l.at - l.ts)
  const dropped = lags.filter((x) => x > 60000).length
  const mb = (x) => (x / 1048576).toFixed(1)

  const lines = [
    `${label}: node ${process.version}, ${connections} connections, sleep ${sleep} s, ${seconds} s of load, ${done} requests served`,
    `  first dispatch ${
      firstIngest ? firstIngest.at - firstRequestAt : "none"
    } ms after the first request`,
    `  dispatches during the load: ${during.length} over ${(
      (drainedAt - loadStart) /
      1000
    ).toFixed(0)} s, longest gap ${(maxGap / 1000).toFixed(1)} s`,
    `  rqt values measured during the load: ${
      lags.length
    }, delay to the server median ${
      lags.length
        ? (lags.sort((a, b) => a - b)[lags.length >> 1] / 1000).toFixed(1)
        : "-"
    } s, max ${
      lags.length ? (Math.max(...lags) / 1000).toFixed(1) : "-"
    } s, ${dropped} older than 60 s on arrival`,
    `  rqt checkups: ${summary("rqt")}`,
    `  cpu checkups: ${summary("cpu")}`,
    `  rqt checkups in the 15 s after the load: ${after15("rqt")}`,
    `  rss idle ${idleRss.toFixed(1)} MB, peak under load ${Math.max(
      ...loadRss,
    ).toFixed(1)} MB; heap used idle ${mb(idle.heapUsed)} MB, after ${mb(
      after.heapUsed,
    )} MB; external idle ${mb(idle.external)} MB`,
    `  stop: ${
      out.match(/reset \d+ ms/)?.[0] || "no reset line"
    }, exit after ${exitMs} ms`,
  ]
  console.log(lines.join("\n"))
  fs.writeFileSync(
    path.join(runDirectory("blocked-loop"), `leaves-${label}.json`),
    JSON.stringify({
      loadStart,
      drainedAt,
      ingests: ingests.map((r) => r.at),
      leaves,
    }),
  )
  process.exit(0)
}
main()
