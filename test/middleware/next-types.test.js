const ts = require("typescript")
const { compile } = require("../types/compile")

test("the middleware fits the types of Next.js", () => {
  expect(
    compile(
      `
        import { NextResponse } from "next/server"
        import type {
          NextFetchEvent,
          NextMiddleware,
          NextRequest,
        } from "next/server"
        import { middleware, withHireFire } from "hirefire-resource/middleware/next"

        export default withHireFire(
          (request: NextRequest, event: NextFetchEvent) => {
            event.waitUntil(Promise.resolve())
            return NextResponse.next({ request })
          },
        )

        const own: NextMiddleware = (request) =>
          NextResponse.rewrite(new URL("/", request.url))

        export const wrapped: NextMiddleware = withHireFire(own)
        export const plain: NextMiddleware = middleware

        // @ts-expect-error
        withHireFire(null)
        // @ts-expect-error
        export const event: NextFetchEvent = { waitUntil: null }
      `,
      {
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
      },
    ),
  ).toEqual([])
}, 60_000)
