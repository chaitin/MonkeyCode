const assert = require('node:assert/strict')
const pty = require(process.argv[2])
assert.equal(process.platform, 'linux')
assert.equal(process.arch, process.argv[3])
const term = pty.spawn('/bin/sh', ['-c', 'printf "monkeyai-native-ok\\n"'], { name: 'xterm-256color', cols: 80, rows: 24, cwd: '/tmp', env: process.env })
let output = ''
const timer = setTimeout(() => { term.kill(); console.error('终端模块测试超时'); process.exit(1) }, 10000)
term.onData(data => { output += data })
term.onExit(({ exitCode }) => {
  clearTimeout(timer)
  assert.equal(exitCode, 0)
  assert.match(output, /monkeyai-native-ok/)
  console.log(`[package] Linux ${process.arch} 终端模块执行测试通过`)
})
