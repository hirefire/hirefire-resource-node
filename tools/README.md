# Tools

Checks that go beyond the test suite. The suite shows that the code does what the tests say. These tools show whether the tests would catch a mistake, and how the client behaves when the server or the host misbehaves. Nothing here ships: `package.json` packs `src/`, `types/`, and three documents only.

Run every script from the repository root with the first Node.js of `.tool-versions`, after `bin/setup` and `tools/bin/services up`. They are not part of `npm run check` or CI, because the mutation run and the soak take long.

| Path                     | Holds                                                                                                                                                             |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bin/services`           | Starts the test services with one Redis per slot                                                                                                                  |
| `bin/sandbox`            | Copies the tree to a throwaway directory. `bin/cell-sandbox` also installs the packages of a cell                                                                 |
| `bin/matrix-run`         | Runs every cell through `bin/run-cell`, with coverage or in random order with a seed                                                                              |
| `bin/coverage-report`    | Merges line and branch coverage of all cells per file, and fails below the floor                                                                                  |
| `bin/mutate`             | Changes `src/` one small step at a time and runs the cells that cover the changed statement                                                                       |
| `bin/mutation-verdicts`  | Reports the score per file. Fails on a surviving change without a verdict (`lib/mutation/rules.js`) and on a score under 90 percent                               |
| `bin/fault-run`          | Runs the client against a local server that misbehaves in 21 ways                                                                                                 |
| `bin/soak`               | Runs a `cluster` app for a long time with faults and worker restarts                                                                                              |
| `bin/host-run`           | Boots the packed tarball in a Linux container under each framework, `cluster`, PM2, `worker_threads`, Watt, and Next.js                                           |
| `bin/gate`               | Runs the matrix and `npm run check`, the two checks that come before a commit                                                                                     |
| `bin/public-api`         | Writes the names the code exports and the type files declare, or checks them with `--check`. `bin/public-api-diff` lists what changed since a commit              |
| `bin/wire-goldens`       | Captures the ingest and lease requests, or checks them with `--check`                                                                                             |
| `baseline/`              | The golden copies of the public names and the wire requests                                                                                                       |
| `evidence/blocked_loop/` | Reproduces a web process whose event loop blocks under a burst of requests, and measures what HireFire would read. `startstop.js` measures the start and the stop |
| `lib/net_guard.js`       | Loaded into every Jest run of the tools. It keeps a connection to a host that is not local from resolving                                                         |
| `results/`               | Where every script writes. Ignored by git                                                                                                                         |

## Coverage

`npm run coverage` runs every cell with coverage and prints lines and branches per file, merged over all cells. It fails below the floor of 98 percent of lines and 95 percent of branches, set at the top of `bin/coverage-report`. The Nest 12 cells add nothing to it, because their runner does not instrument.

## Hosts

`HOST_ONLY=<pattern>` runs the hosts whose names match, and `HOST_VERBOSE=1` records in each result whether the host sends from the dispatch thread or from its event loop.

## Results

No result is committed to this repository. Every script writes under `tools/results/`, which git ignores.

## Throwaway copies

A cell installs its packages into `node_modules`, so two cells never run in one tree. The tools copy the tree to the temporary directory of the system, one copy per Node.js version for the matrix and one per cell for the mutation run. `TOOLS_SANDBOXES` names another place.

`bin/mutate prepare` makes the copies of the mutation run and the map of which test covers which line, and `bin/mutate run` uses both as they are. After a change to `src/` or `test/`, run `prepare` again: otherwise the cells run the tests of before, and a change that a new test catches survives.
