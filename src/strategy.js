const RQT = "rqt"
const JQL = "jql"
const JQS = "jqs"
const CPU = "cpu"
const WRK = "wrk"

function rqt(strategy) {
  return String(strategy) === RQT
}

module.exports = { RQT, JQL, JQS, CPU, WRK, rqt }
