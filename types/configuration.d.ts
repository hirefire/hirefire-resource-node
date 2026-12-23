export = Configuration
declare class Configuration {
  static readonly MAX_NAME_BYTES: number
  logger: Logger | null
  set token(value: string | null | undefined)
  get token(): string | null
  set dispatchThread(value: boolean | null | undefined)
  get dispatchThread(): boolean
  dyno(name: "web"): void
  dyno(
    name: string,
    sampler: () =>
      | number
      | bigint
      | string
      | PromiseLike<number | bigint | string>,
  ): void
}
declare namespace Configuration {
  export { MissingSamplerError, DuplicateDynoError, Logger }
}
import { MissingSamplerError, DuplicateDynoError } from "./errors"
type Logger = {
  error?: ((message: string) => void) | undefined
  warn?: ((message: string) => void) | undefined
  info?: ((message: string) => void) | undefined
}
