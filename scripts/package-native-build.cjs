const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')

assert.equal(process.platform, 'linux')
assert.equal(process.arch, process.argv[2])
// node-pty 1.1 使用 Node-API；镜像内的编译器、headers 和 node-gyp 已齐备，无需 npm install。
execFileSync(process.execPath, ['/usr/local/lib/node_modules/npm/node_modules/node-gyp/bin/node-gyp.js', 'rebuild', '--nodedir=/usr/local'], { cwd: '/work/node-pty', stdio: 'inherit' })
execFileSync(process.execPath, ['/work/smoke.cjs', '/work/node-pty', process.argv[2]], { stdio: 'inherit' })
