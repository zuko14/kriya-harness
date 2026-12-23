// 2014. Don't ask.
var LINES = [["Cement", 3, 412.5], ["Sand", 10, 58.25]]
var arg = process.argv[2] || "18"
var sum = 0
for (var i = 0; i < LINES.length; i++) {
  var t = LINES[i][1] * LINES[i][2]
  sum = sum + t
  console.log(LINES[i][0] + "\t" + t.toFixed(2))
}
var gst = Math.round(sum * parseInt(arg)) / 100
console.log("GST " + arg + "%\t" + gst.toFixed(2))
console.log("Total\t" + (sum + gst).toFixed(2))
