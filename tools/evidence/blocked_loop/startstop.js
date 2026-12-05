// Start cost on the caller, time to the first ingest request, and a stop
// against a server that stops answering while a dispatch is in flight.
// node startstop.js <client tree> <label>
const path = require("path")
const tree = process.argv[2]
const ServerProcess = require("../../lib/server_process")
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  const server = await ServerProcess.start()
  Object.assign(process.env, {
    HIREFIRE_TOKEN: "local-token",
    HIREFIRE_DATA_URL: server.url,
    DYNO: "web.1",
  })
  const HireFire = require(path.join(tree, "src"))
  const { processRequestQueueTime } = require(
    path.join(tree, "src", "middleware"),
  )
  HireFire.configuration.logger = {
    info() {},
    warn: (m) => warnings.push(m),
    error: (m) => warnings.push(m),
    debug() {},
  }
  const warnings = []
  const t0 = Date.now()
  const s0 = process.hrtime.bigint()
  processRequestQueueTime(String(Date.now() - 5))
  const startCost = Number(process.hrtime.bigint() - s0) / 1e6
  let first = null
  while (Date.now() - t0 < 3000) {
    const ingests = (await server.requests(0)).filter(
      (r) => r.path === "/metrics/ingest",
    )
    if (ingests.length) {
      first = ingests[0].at - t0
      break
    }
    await wait(5)
  }
  await wait(2500)
  await server.mode("stall")
  await wait(1500)
  const s1 = Date.now()
  await HireFire.reset()
  const stop = (Date.now() - s1) / 1000
  await server.stop()
  console.log(
    `${process.argv[3]}: node ${
      process.version
    }, first request with the start ${startCost.toFixed(
      2,
    )} ms, first ingest after ${first} ms, stop against a stalled server ${stop.toFixed(
      2,
    )} s, lines: ${warnings.map((w) => w.slice(11, 70)).join(" | ")}`,
  )
  process.exit(0)
}
main()
