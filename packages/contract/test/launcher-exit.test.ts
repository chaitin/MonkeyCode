/**
 * [INPUT]: 依赖真实测试运行时启动器与独立 Node 子进程。
 * [OUTPUT]: 验证运行时清理完成后测试进程能及时退出。
 * [POS]: 契约夹具的生命周期回归；防止关闭期限计时器拖住每个测试文件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'

test('disposing the runtime leaves no shutdown timer keeping the test process alive', { timeout: 45_000 }, async t => {
  const script = `
    import { launchRuntime } from ${JSON.stringify(new URL('../src/launch.ts', import.meta.url).href)};
    const runtime = await launchRuntime();
    await runtime.dispose();
    process.stdout.write('disposed\\n');
  `
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'pipe'] })
  let output = '', error = ''
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', chunk => { error += chunk })
  let timer: ReturnType<typeof setTimeout> | undefined
  t.after(() => { clearTimeout(timer); child.kill('SIGKILL') })
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject)
    child.stdout.on('data', chunk => {
      output += chunk
      if (output.includes('disposed\n') && !timer) {
        timer = setTimeout(() => reject(new Error('runtime disposed but its test process still has live handles')), 3_000)
      }
    })
    child.once('close', (code, signal) => {
      clearTimeout(timer)
      try {
        assert.equal(code, 0, `launcher exited with ${code}/${signal}: ${error}`)
        assert.ok(output.includes('disposed\n'), 'runtime cleanup completed before exit')
        resolve()
      } catch (failure) { reject(failure) }
    })
  })
})
