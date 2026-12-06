"use strict"

const { rule } = require("./verdicts")

const SESSION = "src/dispatcher/session.js"
const SENDER = "src/dispatcher/sender.js"
const LOOP = "src/dispatcher/loop.js"
const THREAD = "src/dispatcher/thread.js"
const CONTEXT = "src/dispatcher/thread/context.js"
const LEASE = "src/lease.js"
const PG_BOSS = "src/macro/pg_boss.js"

rule(
  {
    mutator: "statement",
    original: /^this\._\w+ = (null|false)$/,
    replacement: ";",
  },
  "equivalent",
  "a field that is never set reads as null or false in every check of its class",
)
rule(
  {
    file: LEASE,
    mutator: "statement",
    original: /^this\._(expiresAt|nextSampleAt) = performance\.now\(\)$/,
    on: /^ {4}this\._(expiresAt|nextSampleAt) = performance\.now\(\)$/,
  },
  "equivalent",
  "a lease without a time for its first request asks at once, and its first grant sets the time of the first sample",
)
rule(
  {
    mutator: "string",
    replacement: '""',
    on: /^\s+"[a-z]+(_[a-z]+)+",$/,
    files:
      /^src\/(sampler|lease|middleware|configuration|dispatcher\/sender)\.js$/,
  },
  "equivalent",
  "the kind of a once-only line only keeps its keys apart from those of another kind, and an empty kind still differs from every other",
)
rule(
  { file: SENDER, mutator: "number", original: "5", replacement: "6" },
  "equivalent",
  "five doublings of the lowest dispatch frequency already pass the limit of 30 seconds, so a sixth changes no interval",
)
rule(
  {
    file: SESSION,
    mutator: "condition",
    original: "this._lease.granted()",
    replacement: "true",
  },
  "equivalent",
  "a sample loop that starts without the lease ends before its first round, because the loop checks the lease itself",
)
rule(
  {
    file: LOOP,
    mutator: "statement",
    original: "this._sleepers.delete(sleeper)",
  },
  "accepted",
  "a sleeper that stays in the set costs memory and changes no result, which only the soak run can see",
)
rule(
  {
    files: /^src\/macro\/bull(mq)?\.js$/,
    mutator: "string",
    original: '"-inf"',
  },
  "equivalent",
  "Redis reads an empty minimum as zero, and no score of the delayed set is below zero",
)
rule(
  { file: PG_BOSS, on: /connectionIdSeq/ },
  "equivalent",
  "the number only has to differ from one borrowed connection to the next",
)
rule(
  { file: PG_BOSS, mutator: "string", on: /opts\.database \|\| ""/ },
  "equivalent",
  "the text stands in for a missing database name in a cache key, and every text does that",
)
rule(
  {
    file: "src/dispatcher/payload.js",
    mutator: "number",
    on: /EMPTY_BUCKET = /,
    original: "0",
    replacement: "1",
  },
  "equivalent",
  "a bucket without a request is sent as an empty leaf, whatever its sum",
)
rule(
  {
    file: "src/middleware.js",
    mutator: "number",
    original: "1e17",
    replacement: "100000000000000000",
  },
  "equivalent",
  "both texts are the same number",
)
rule(
  {
    file: "src/buffer.js",
    mutator: "boundary",
    on: /count > MetricsBuffer\.SAMPLE_COUNT_LIMIT/,
  },
  "equivalent",
  "a bucket of exactly the limit keeps its mean and its count when it is clamped to the limit",
)
rule(
  {
    file: "src/source/cpu/usage.js",
    mutator: "number",
    original: "1",
    replacement: "2",
    on: /\.slice\(close \+ 1\)/,
  },
  "equivalent",
  "the character after the closing parenthesis of a stat line is a space, which the trim removes",
)
rule(
  {
    file: "src/dispatcher.js",
    mutator: "string",
    original: '"HireFire"',
    on: /^const LOADED = new AsyncResource\(/,
  },
  "equivalent",
  "the type of the async resource only labels it for the async hooks of the app, and the session starts in the context where the module was loaded whatever the label",
)
rule(
  {
    file: "src/host.js",
    mutator: "string",
    original: '"hirefire-resource"',
    on: /^const KEY = /,
  },
  "equivalent",
  "the name only keeps the entry of the client apart from what other code keeps in the environment data of a thread, and every name does that",
)
rule(
  {
    file: THREAD,
    mutator: "statement",
    original: "this._sampleShippedAt = -Infinity",
  },
  "equivalent",
  "the first sample is handed over at once either way, because the time since an unset time is not a number, and no such difference is below the interval",
)
rule(
  { file: THREAD, mutator: "string", original: '"utf8"', on: /readFileSync/ },
  "equivalent",
  "JSON.parse reads a Buffer by its text, so the manifest parses with or without the encoding",
)
rule(
  { file: CONTEXT, mutator: "statement", original: "this._state = {}" },
  "equivalent",
  "every read of the state follows the first tick, which sets it",
)
rule(
  {
    file: "src/buffer.js",
    mutator: "statement",
    original: "this.onSample = null",
  },
  "equivalent",
  "a hook that was never set and a hook set to null both call nothing",
)
rule(
  {
    file: "src/macro/bullmq.js",
    mutator: "string",
    original: '"paused"',
    on: /^const STATES = /,
  },
  "equivalent",
  "a queue whose only key is its paused list holds no job that counts, since the paused list is not counted, so finding it adds nothing to the size",
)
rule(
  {
    files: /^src\/dispatcher\/(session|thread\/worker)\.js$/,
    mutator: ["condition", "boundary"],
    on: /^\s+if \(hold > 0\) await (this\._)?loop\.pause\(hold\)$/,
  },
  "equivalent",
  "a pause of no seconds ends on the next turn of the event loop, so the first pass goes out as soon as without it",
)
rule(
  {
    file: "src/log.js",
    mutator: ["number", "boundary"],
    original: /^(0x100|0x10000|<)$/,
    on: /^\s+code < 0x100 \? /,
  },
  "equivalent",
  "the log escapes only control and separator characters, and the code points 0x100, 0x101, 0x10000, and 0x10001 are letters",
)
rule(
  {
    file: "src/log.js",
    mutator: "return",
    original: "null",
    on: /error\?\.toString !== Error\.prototype\.toString/,
  },
  "equivalent",
  "the one caller reads the result with ||, which takes undefined as it takes null",
)
rule(
  {
    file: "src/log.js",
    mutator: ["number", "unary"],
    original: /^-?1$/,
    on: /const stop = start < 0 \? -1 : /,
  },
  "equivalent",
  "without a scheme the start is -1, so a stop has to reach 2 to hide anything, and -1, -2, and 1 all stay below it",
)
rule(
  {
    file: "src/configuration.js",
    mutator: "logical",
    original: " ?? null",
    on: /this\.#dispatchThread = value \?\? null/,
  },
  "equivalent",
  "the getter reads the field with ??, which takes undefined as it takes null",
)
rule(
  {
    file: "src/client.js",
    mutator: "statement",
    original: 'this.name = "RequestError"',
  },
  "equivalent",
  "the log names an error without a name of its own by its class, which is RequestError either way, and the package does not export the class",
)
