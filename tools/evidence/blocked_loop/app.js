// A plain web process: each request goes through the client's middleware,
// /?sleep=N blocks the event loop for N seconds, and /?spin=N burns CPU.
// node app.js <client tree>   (PORT, HIREFIRE_TOKEN, HIREFIRE_DATA_URL, DYNO set)
const http = require("http")
const tree = process.argv[2]
const HireFire = require(`${tree}/src/index.js`)
const middleware =
  HireFire.middleware?.connect || require(`${tree}/src/middleware/connect.js`)
const block = new Int32Array(new SharedArrayBuffer(4))

const server = http.createServer((req, res) => {
  middleware(req, res, () => {
    const seconds = Number(
      new URL(req.url, "http://x").searchParams.get("sleep") || 0,
    )
    if (seconds > 0) Atomics.wait(block, 0, 0, seconds * 1000)
    const spin = Number(
      new URL(req.url, "http://x").searchParams.get("spin") || 0,
    )
    const until = performance.now() + spin * 1000
    while (performance.now() < until) {}
    if (req.url.startsWith("/memory")) {
      res.end(JSON.stringify(process.memoryUsage()))
      return
    }
    res.end("ok")
  })
})
server.keepAliveTimeout = 120000
server.listen(Number(process.env.PORT), "127.0.0.1", () =>
  console.log("listening"),
)
process.on("SIGTERM", async () => {
  const t = Date.now()
  server.close()
  if (HireFire.reset) await HireFire.reset()
  console.log(`reset ${Date.now() - t} ms`)
  process.exit(0)
})
