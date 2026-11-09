/**
 * [INPUT]: 依赖鸿蒙构建脚本对环境变量、SDK 目录、工具链输出与 ELF 头部的约定。
 * [OUTPUT]: 验证环境缺失能被逐项报告，且 aarch64/架构错配与 TLSDESC 重定位会被拒绝。
 * [POS]: 鸿蒙 CI 预检回归；防止新增检查在镜像变化时静默放行。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { RUNTIME_FILES, RUNTIME_BINARIES, MIN_RUNTIME_BINARY_BYTES, OHOS_ARTIFACTS, artifactProblems, compatibleApi, elfTargetProblems, sdkApi, sdkProblems, tlsDescCount, toolchainProblems } from './ohos-env.mjs'

function temporaryProject() {
  const project = mkdtempSync(join(tmpdir(), 'monkeyai-ohos-env-'))
  mkdirSync(join(project, 'harmony'), { recursive: true })
  mkdirSync(join(project, 'apps/runtime'), { recursive: true })
  mkdirSync(join(project, 'vendor/docserver/office-preview-server'), { recursive: true })
  writeFileSync(join(project, 'harmony/build-profile.json5'), '{ "compatibleSdkVersion": "6.0.0(20)" }')
  writeFileSync(join(project, 'apps/runtime/go.mod'), 'module x\n\ntoolchain go1.26.9\n')
  writeFileSync(join(project, 'vendor/docserver/office-preview-server/rust-toolchain.toml'), '[toolchain]\nchannel = "1.89.0"\n')
  return project
}

function touch(file) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, '')
}

function fakeSdk(project) {
  const deveco = mkdtempSync(join(tmpdir(), 'monkeyai-ohos-sdk-'))
  const native = join(deveco, 'sdk/default/openharmony/native')
  for (const file of [
    join(native, 'llvm/bin/clang'),
    join(native, 'llvm/bin/clang++'),
    join(native, 'sysroot/usr/include/node_api.h'),
    join(native, 'oh-uni-package.json'),
    join(deveco, 'sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar'),
  ]) touch(file)
  // clang 需要执行位：预检按 R_OK|X_OK 判定，缺执行位会被判成"没有访问权限"
  for (const file of ['llvm/bin/clang', 'llvm/bin/clang++']) chmodSync(join(native, file), 0o755)
  writeFileSync(join(native, 'oh-uni-package.json'), '{ "apiVersion": "26" }')

  const runtime = join(deveco, 'electron-runtime')
  for (const relative of RUNTIME_FILES) touch(join(runtime, relative))
  // 二进制类文件要过体积下限，否则预检会判成「不是完整运行时」
  for (const relative of RUNTIME_BINARIES) {
    writeFileSync(join(runtime, relative), Buffer.alloc(MIN_RUNTIME_BINARY_BYTES))
  }
  return { DEVECO_HOME: deveco, HARMONY_RUNTIME_DIR: runtime }
}

test('compatibleSdkVersion 与 SDK API 按整数比较', () => {
  assert.equal(compatibleApi('"compatibleSdkVersion": "6.0.0(20)"'), 20)
  assert.throws(() => compatibleApi('{}'), /compatibleSdkVersion/)
  assert.equal(sdkApi('{ "apiVersion": "26" }', 'x.json'), 26)
  assert.throws(() => sdkApi('{}', 'x.json'), /apiVersion/)
})

test('环境齐全时不报问题，缺一项就点名具体文件', () => {
  const project = temporaryProject()
  const environment = fakeSdk(project)
  assert.deepEqual(sdkProblems(project, environment), [])

  const missing = sdkProblems(project, { ...environment, DEVECO_HOME: undefined })
  assert.deepEqual(missing, ['未设置 DEVECO_HOME：鸿蒙构建需要 DevEco command-line-tools 提供 clang 与 sysroot'])

  const broken = { ...environment, HARMONY_RUNTIME_DIR: join(environment.DEVECO_HOME, 'nowhere') }
  const problems = sdkProblems(project, broken)
  assert.equal(problems.filter(problem => problem.includes('Electron OHOS 运行时文件')).length, RUNTIME_FILES.length)

  const native = join(environment.DEVECO_HOME, 'sdk/default/openharmony/native')
  rmSync(join(native, 'llvm/bin/clang'))
  assert.deepEqual(sdkProblems(project, environment), [`缺少 clang：${join(native, 'llvm/bin/clang')}（检查 DEVECO_HOME 与镜像内的读权限）`])
})

test('运行时文件存在但不足 1 MB 时判成不完整运行时', () => {
  const project = temporaryProject()
  const environment = fakeSdk(project)
  const runtime = environment.HARMONY_RUNTIME_DIR
  // 8 个文件都还在，只把其中一个二进制截成 0 字节：这是解包失败留下的空壳形态
  writeFileSync(join(runtime, 'libs/libelectron.so'), '')

  const problems = sdkProblems(project, environment)
  assert.equal(problems.length, 1)
  assert.match(problems[0], /libs\/libelectron\.so 只有 0 字节/)
  assert.match(problems[0], /重新解包 electron-runtime\.tar\.gz/)

  // 刚好到下限就通过：判据是「< 1 MB」，不是「<= 1 MB」
  writeFileSync(join(runtime, 'libs/libelectron.so'), Buffer.alloc(MIN_RUNTIME_BINARY_BYTES))
  assert.deepEqual(sdkProblems(project, environment), [])
})

test('SDK API 低于兼容级别或签名版本不一致都会被拒绝', () => {
  const project = temporaryProject()
  const environment = fakeSdk(project)
  const native = join(environment.DEVECO_HOME, 'sdk/default/openharmony/native')
  writeFileSync(join(native, 'oh-uni-package.json'), '{ "apiVersion": "19" }')
  writeFileSync(join(project, 'harmony/build-profile.json5'), '{ "compatibleSdkVersion": "6.0.0(21)" }')
  const problems = sdkProblems(project, environment)
  assert.ok(problems.some(problem => problem.includes('与签名脚本的 20 不一致')))
  assert.ok(problems.some(problem => problem.includes('SDK API 19 低于')))
})

test('工具链按固定版本与 OHOS target 核对，找不到命令时报告而不是崩溃', () => {
  const project = temporaryProject()
  const run = (command, args) => {
    if (command === 'go') return 'go version go1.26.9 linux/amd64\n'
    if (command === 'rustup' && args[0] === 'toolchain') return '1.89.0-x86_64-unknown-linux-gnu (active)\n1.96.0-x86_64-unknown-linux-gnu\n'
    if (command === 'rustup') return 'x86_64-unknown-linux-gnu\naarch64-unknown-linux-ohos\n'
    return '6.0.0\n'
  }
  assert.deepEqual(toolchainProblems(project, { run }), [])

  const withoutTarget = (command, args) => command === 'rustup' && args[0] === 'target' ? 'x86_64-unknown-linux-gnu\n' : run(command, args)
  const problems = toolchainProblems(project, { run: withoutTarget })
  assert.equal(problems.filter(problem => problem.includes('没有安装 aarch64-unknown-linux-ohos')).length, 2)

  const failing = () => { throw new Error('spawn ENOENT') }
  assert.ok(toolchainProblems(project, { run: failing }).some(problem => problem.includes('找不到可用的 go')))
})

function elfHeader({ machine = 0xb7 } = {}) {
  const buffer = Buffer.alloc(64)
  buffer.writeUInt32BE(0x7f454c46, 0)
  buffer[4] = 2
  buffer[5] = 1
  buffer.writeUInt16LE(machine, 18)
  return buffer
}

test('ELF 头部只接受 64 位小端 aarch64', () => {
  assert.deepEqual(elfTargetProblems(elfHeader(), 'x'), [])
  assert.match(elfTargetProblems(elfHeader({ machine: 0x3e }), 'x')[0], /不是 aarch64/)
  assert.match(elfTargetProblems(Buffer.from('not elf'), 'x')[0], /不是 ELF/)
})

test('TLSDESC 重定位会被数出来', () => {
  const buffer = Buffer.alloc(256)
  elfHeader().copy(buffer)
  buffer.writeBigUInt64LE(64n, 0x28)
  buffer.writeUInt16LE(64, 0x3a)
  buffer.writeUInt16LE(2, 0x3c)
  buffer.writeUInt32LE(4, 64 + 4)
  buffer.writeBigUInt64LE(192n, 64 + 24)
  buffer.writeBigUInt64LE(24n, 64 + 32)
  buffer.writeBigUInt64LE(24n, 64 + 56)
  buffer.writeBigUInt64LE(1031n, 192 + 8)
  assert.equal(tlsDescCount(buffer), 1)

  buffer.writeBigUInt64LE(1027n, 192 + 8)
  assert.equal(tlsDescCount(buffer), 0)
})

test('产物核对要求清单齐全、架构正确且没有 TLSDESC', () => {
  const directory = mkdtempSync(join(tmpdir(), 'monkeyai-ohos-bin-'))
  for (const name of OHOS_ARTIFACTS) {
    if (name === 'font_subtitution.yaml') writeFileSync(join(directory, name), 'x: y\n')
    else writeFileSync(join(directory, name), elfHeader())
  }
  writeFileSync(join(directory, 'monkeyai-runtime-LICENSES.txt'), '')
  assert.deepEqual(artifactProblems(directory), [])

  writeFileSync(join(directory, 'vectorizer.node'), elfHeader({ machine: 0x3e }))
  assert.match(artifactProblems(directory)[0], /vectorizer\.node 的机器类型/)

  const empty = mkdtempSync(join(tmpdir(), 'monkeyai-ohos-empty-'))
  assert.equal(artifactProblems(empty).length, OHOS_ARTIFACTS.length)
})
