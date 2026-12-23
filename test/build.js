const { execFileSync } = require("child_process")
const path = require("path")

module.exports = () => {
  const build = path.resolve(__dirname, "..", "bin", "build")
  execFileSync(process.execPath, [build, "--if-stale"], { stdio: "inherit" })
}
