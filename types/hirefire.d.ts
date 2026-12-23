export = HireFire
declare class HireFire {
  readonly configuration: Configuration
  configure<R = void>(
    fn: (config: Configuration) => R extends PromiseLike<any> ? never : R,
  ): Configuration
  boot(): Configuration
  reset(): Promise<boolean>
}
import Configuration = require("./configuration")
