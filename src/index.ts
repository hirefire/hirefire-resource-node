import type { Cluster } from "cluster"
import { HireFire as Client } from "./hirefire"
import { Host } from "./host"
import { VERSION } from "./version"

const cluster: Cluster = require("cluster")

const key = Symbol.for(`hirefire-resource@${VERSION}`)
const shared = globalThis as typeof globalThis & { [key]?: Client }

if (!shared[key]) {
  const instance = new Client()
  cluster.on("fork", () => instance._handOver())
  Host.onHandOver(() => instance._handOver())
  shared[key] = instance
}

const HireFire: Client = shared[key]

export = HireFire
