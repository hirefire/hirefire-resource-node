export const dynamic = "force-dynamic"

export default async function Page({ searchParams }) {
  const seconds = Number((await searchParams).sleep)
  if (seconds > 0) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000)
  }
  return <p>ok</p>
}
