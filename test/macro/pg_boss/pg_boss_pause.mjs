import * as pgBossModule from "pg-boss"

const PgBoss = pgBossModule.PgBoss || pgBossModule.default || pgBossModule

const [url, schema, queue, action] = process.argv.slice(2)
if (
  !url ||
  !schema ||
  !queue ||
  !["pause", "resume", "send", "fetch"].includes(action)
) {
  console.error(
    "usage: node test/macro/pg_boss/pg_boss_pause.mjs <url> <schema> <queue> pause|resume|send|fetch",
  )
  process.exit(2)
}

const boss = new PgBoss({ connectionString: url, schema })
try {
  await boss.start()
  if (action === "send") {
    await boss.send(queue, {})
  } else if (action === "fetch") {
    const jobs = await boss.fetch(queue)
    console.log(JSON.stringify({ fetched: jobs ? jobs.length : 0 }))
  } else {
    await boss[`${action}Queue`](queue)
  }
} finally {
  try {
    await boss.stop({ graceful: false, timeout: 2_000 })
  } catch {}
}
