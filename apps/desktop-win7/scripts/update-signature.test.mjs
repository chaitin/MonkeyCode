/**
 * [INPUT]: 依赖共享 Windows 发布者配置、文件系统、锁定验签协议、执行替身，以及 Windows 上的真实 PowerShell。
 * [OUTPUT]: 提供验证签名结果、发布者、摘要、路径替换与受保护启动；PowerShell 不读输入管道，默认执行器关闭 stdin 并说明失败原因，
 *           Windows 上经 Node 真实执行验签能自行结束。
 * [POS]: Win7 更新安全边界；任何验证失败都拒绝安装。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync, rmSync, symlinkSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { verifyUpdateSignature, parseSignatureResult, installVerifiedUpdate, quoteWindowsArgument, runSignatureVerifier, VERIFY_TIMEOUT_MS } from '../src/adapters/update-signature.ts'
import { publisherMatches } from '../src/adapters/publisher-dn.mts'

const publisher = 'CN=MonkeyAI, O=Chaitin, C=CN'
function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'monkeyai-signature-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = join(directory, "更新 '[1] $file.exe")
  writeFileSync(file, 'fixture installer')
  const sha512 = createHash('sha512').update(readFileSync(file)).digest('base64')
  const result = patch => {
    const data = { status: 0, path: file, subject: publisher, product: 'MonkeyAI Legacy', sha512, ...patch }
    return ['MONKEYAI_AUTHENTICODE_V2', String(data.status), ...[data.path, data.subject, data.product].map(value => Buffer.from(value).toString('base64')), data.sha512].join('\r\n') + '\r\n'
  }
  return { directory, file, result, sha512 }
}

test('a valid full publisher matches independent of DN ordering; paths are passed without shell interpolation', async t => {
  const f = fixture(t)
  const result = await verifyUpdateSignature(['C=CN, CN=MonkeyAI, O=Chaitin'], f.file, { run: async (executable, args, options) => {
    assert.match(executable, /System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/)
    assert.equal(options.shell, undefined)
    assert.equal(options.env.MONKEYAI_VERIFY_UPDATE_FILE, f.file)
    assert.equal(options.env.MONKEYAI_VERIFY_UPDATE_MODE, 'verify')
    // 不加 -InputFormat None 时，PowerShell 2.0 输出结果后一直等输入管道关闭，直到被超时杀掉（Win7 实机复现）
    assert.deepEqual(args.slice(0, -1), ['-NoLogo', '-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-EncodedCommand'])
    assert.equal(options.timeout, VERIFY_TIMEOUT_MS)
    assert.equal(args.includes(f.file), false)
    assert.match(Buffer.from(args.at(-1), 'base64').toString('utf16le'), /WildcardPattern\]::Escape\(\$file\)/)
    assert.match(options.env.PSModulePath, /System32\\WindowsPowerShell\\v1\.0\\Modules$/)
    return f.result()
  } })
  assert.equal(result, null)
})

test('现有 Windows 公司名直接用于下载验证和锁内安装，错误 CN 仍拒绝', async t => {
  const f = fixture(t)
  const require = createRequire(import.meta.url)
  const { publisherName } = require('js-yaml').load(readFileSync(new URL('../../desktop/electron-builder.yml', import.meta.url), 'utf8')).win.signtoolOptions
  const result = f.result({ subject: `CN=${publisherName}, O=Chaitin, C=CN, OU=Release` })
  for (const names of [[publisherName], [`CN=${publisherName}, O=Chaitin`]]) {
    assert.equal(await verifyUpdateSignature(names, f.file, { run: async () => result }), null)
    await installVerifiedUpdate(names, f.file, ['--updated'], f.sha512, { spawn: helper(t, result), timeout: 2000 })
    await assert.rejects(verifyUpdateSignature(names, f.file, { run: async () => f.result() }), /publisher/)
  }
  assert.equal(publisherMatches(['O=Chaitin'], publisher), true)
  assert.equal(publisherMatches(['CN=MonkeyAI, O=Other'], publisher), false)
})

test('missing verifier, timeout, old PowerShell and malformed output never count as a valid signature', async t => {
  const f = fixture(t)
  for (const message of ['ENOENT', 'ETIMEDOUT', 'PowerShell 2.0 is required']) {
    await assert.rejects(verifyUpdateSignature([publisher], f.file, { run: async () => { throw new Error(message) } }), new RegExp(message))
  }
  for (const output of ['', 'not json', '{}', 'null', f.result({ status: 3 }), f.result({ product: 'MonkeyAI' }), f.result({ path: f.file + '.other' }), f.result({ subject: 'CN=Other, O=Chaitin, C=CN' })]) {
    await assert.rejects(verifyUpdateSignature([publisher], f.file, { run: async () => output }))
  }
})

test('signature envelope rejects extra results, malformed Base64 and invalid UTF-8', t => {
  const f = fixture(t)
  assert.equal(parseSignatureResult(f.result()).path, f.file)
  for (const output of [f.result() + f.result(), f.result() + 'extra\r\n', f.result().replace('MONKEYAI_AUTHENTICODE_V2', 'UNTRUSTED'), f.result().replace('0\r\n', '00\r\n'), f.result().replace(f.sha512, 'invalid'), f.result().replace(Buffer.from(f.file).toString('base64'), '!!!!'), f.result().replace(Buffer.from(f.file).toString('base64'), '/w==')]) {
    assert.throws(() => parseSignatureResult(output), /Invalid update signature/)
  }
})

test('publisher comparison rejects duplicate attributes and unsupported multi-valued RDNs', async t => {
  const f = fixture(t)
  for (const subject of [
    'CN=Other, CN=MonkeyAI, O=Chaitin, C=CN',
    'CN=MonkeyAI, O=Other Organization, O=Chaitin, C=CN',
    'CN=MonkeyAI, O=Chaitin, OU=Other, OU=Team, C=CN',
    'CN=MonkeyAI+O=Chaitin, C=CN',
    'CN=MonkeyAI, O=Chaitin, C=CN,',
  ]) await assert.rejects(verifyUpdateSignature([publisher], f.file, { run: async () => f.result({ subject }) }), /publisher/)
  assert.equal(publisherMatches(['CN="MonkeyAI, Inc.", O=Chaitin'], 'O=Chaitin, CN=MonkeyAI\\, Inc.'), true)
  assert.equal(publisherMatches(['CN=中文, O=Chaitin'], 'CN=\\E4\\B8\\AD\\E6\\96\\87, O=Chaitin'), true)
  assert.equal(publisherMatches(['CN=MonkeyAI, O=Chaitin'], 'CN=MonkeyAI\\ , O=Chaitin'), false, 'escaped spaces are part of the name')
  assert.throws(() => publisherMatches([publisher], 'CN="MonkeyAI, O=Chaitin, C=CN'), /publisher/)
})

test('restoring the original inode after verifying another payload (ABA) is rejected by the locked digest', async t => {
  const f = fixture(t), saved = join(f.directory, 'saved.exe'), trusted = join(f.directory, 'trusted.exe')
  writeFileSync(trusted, 'different signed installer')
  await assert.rejects(verifyUpdateSignature([publisher], f.file, { run: async () => {
    renameSync(f.file, saved)
    renameSync(trusted, f.file)
    const sha512 = createHash('sha512').update(readFileSync(f.file)).digest('base64')
    const result = f.result({ sha512 })
    renameSync(f.file, trusted)
    renameSync(saved, f.file)
    return result
  } }), /changed/)
  assert.equal(readFileSync(f.file, 'utf8'), 'fixture installer')
})

function helper(t, output, behavior = 'start') {
  return (_executable, args, options) => {
    assert.equal(options.env.MONKEYAI_VERIFY_UPDATE_MODE, 'install')
    assert.deepEqual(args.slice(0, -1), ['-NoLogo', '-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-EncodedCommand'])
    const script = `process.stdout.write(process.argv[1]); process.stdin.once('data', data => { if (data.toString() !== 'INSTALL\\n') process.exit(3); if (process.argv[2] === 'fail') process.exit(4); process.stdout.write('MONKEYAI_UPDATE_STARTED\\n'); process.stdin.destroy(); });`
    const child = spawn(process.execPath, ['-e', script, output, behavior], { stdio: 'pipe' })
    t.after(() => child.kill())
    return child
  }
}

test('installer launch waits for verification and rejects modified caches, invalid publishers and startup failures', async t => {
  const f = fixture(t)
  await installVerifiedUpdate([publisher], f.file, ['--updated'], f.sha512, { spawn: helper(t, f.result()), timeout: 2000 })
  await assert.rejects(installVerifiedUpdate([publisher], f.file, [], f.sha512, { spawn: helper(t, f.result({ subject: 'CN=Other' })), timeout: 2000 }), /publisher/)
  await assert.rejects(installVerifiedUpdate([publisher], f.file, [], f.sha512, { spawn: helper(t, f.result(), 'fail'), timeout: 2000 }), /before starting/)
  await assert.rejects(installVerifiedUpdate([publisher], f.file, [], f.sha512, { spawn: helper(t, ''), timeout: 100 }), /timed out/)
  writeFileSync(f.file, 'replaced after download')
  await assert.rejects(installVerifiedUpdate([publisher], f.file, [], f.sha512, { spawn: () => { throw new Error('Must not start helper') } }), /downloaded release/)
  assert.equal(quoteWindowsArgument('C:\\folder with spaces\\'), '"C:\\folder with spaces\\\\"')
  assert.equal(quoteWindowsArgument('a"b'), '"a\\"b"')
  assert.throws(() => quoteWindowsArgument('bad\nargument'), /Invalid installer/)
})

test('缺失或畸形的发布者配置、验签期间变化的文件仍拒绝', async t => {
  const f = fixture(t)
  for (const names of [[], [''], ['  '], ['bad\nname'], [null], ['CN='], ['CN=MonkeyAI, CN=Other']]) {
    await assert.rejects(verifyUpdateSignature(names, f.file, { run: async () => { throw new Error('Invalid configuration reached the verifier') } }), /publisher/)
  }
  await assert.rejects(verifyUpdateSignature([publisher], f.file, { run: async () => { writeFileSync(f.file, 'modified installer'); return f.result() } }), /changed/)
})

test('a symlink cannot be used as the installer verification target', { skip: process.platform === 'win32' }, async t => {
  const f = fixture(t), link = join(f.directory, 'linked.exe')
  symlinkSync(f.file, link)
  await assert.rejects(verifyUpdateSignature([publisher], link, { run: async () => f.result() }), /regular file/)
})


test('安装授权等待运行时回收，回收失败不发送 INSTALL', async t => {
  const f = fixture(t)
  let ready, release
  const reached = new Promise(resolve => { ready = resolve })
  const barrier = new Promise(resolve => { release = resolve })
  let completed = false
  const install = installVerifiedUpdate([publisher], f.file, [], f.sha512, {
    spawn: helper(t, f.result()), timeout: 2000,
    beforeLaunch: async () => { ready(); await barrier },
  }).then(() => { completed = true })
  await reached
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(completed, false)
  release()
  await install
  await assert.rejects(installVerifiedUpdate([publisher], f.file, [], f.sha512, {
    spawn: helper(t, f.result()), timeout: 2000,
    beforeLaunch: async () => { throw new Error('runtime shutdown failed') },
  }), /runtime shutdown failed/)
})

test('默认执行器立即关闭子进程的输入，失败时说明是超时、退出码还是错误输出', async () => {
  // 子进程要等输入关闭才输出：execFile 默认留着 stdin 管道，不关就一直等到超时
  const waitsForStdin = "process.stdin.resume(); process.stdin.on('end', () => process.stdout.write('stdin closed'))"
  assert.equal(await runSignatureVerifier(process.execPath, ['-e', waitsForStdin], { timeout: 10_000 }), 'stdin closed')
  await assert.rejects(runSignatureVerifier(process.execPath, ['-e', 'process.exit(3)'], { timeout: 10_000 }), /exited with code 3/)
  await assert.rejects(runSignatureVerifier(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { timeout: 300 }), /timed out/)
  await assert.rejects(runSignatureVerifier(process.execPath, ['-e', "process.stderr.write('verifier\\nfailed')"], { timeout: 10_000 }), /stderr: verifier failed/)
})

test('Windows 上经 Node 真实执行 PowerShell 验签能自行结束并给出结果', { skip: process.platform !== 'win32', timeout: 3 * VERIFY_TIMEOUT_MS }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'monkeyai-real-signature-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = join(directory, 'signed.exe')
  copyFileSync(process.execPath, file)
  // node.exe 不是兼容版安装包：签名有效时报产品不符，未签名的自编 Node 报签名无效。两种都说明 PowerShell 跑完、结果解析通过
  await assert.rejects(verifyUpdateSignature(['北京长亭未来科技有限公司'], file), /^Error: Update (?:is not a MonkeyAI Legacy installer|signature is not valid)$/)
})
