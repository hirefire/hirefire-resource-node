const { processRequestQueueTime } = require("../../../dist/middleware")

processRequestQueueTime(String(Date.now()))
setTimeout(() => {}, 1500)
