require("node:child_process").execSync("node -e \"require('fs').writeFileSync('ran-deploy.txt', '1')\"")
console.log("deployed")
