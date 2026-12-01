/**
 * [INPUT]: 依赖临时目录与 AppImage 扩展复制模块。
 * [OUTPUT]: 验证复制到 userData、版本跳过与整份刷新、非本应用目录拒绝、源清单缺失。
 * [POS]: AppImage 扩展持久化回归；不启动浏览器或 Electron。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { appImageExtensionDirectory, publishAppImageExtension } from '../src/main/browser/appimage-extension.ts'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-appimage-extension-'))
  const source = join(root, 'source'), userData = join(root, 'user-data')
  mkdirSync(join(source, 'icons'), { recursive: true })
  writeFileSync(join(source, 'manifest.json'), '{"key":"abc"}\n')
  writeFileSync(join(source, 'worker.js'), 'connect()\n')
  writeFileSync(join(source, 'icons/16.png'), 'png')
  return { root, source, userData, target: appImageExtensionDirectory(userData) }
}

test('appImageExtensionDirectory puts the copy under user data', () => {
  assert.equal(appImageExtensionDirectory('/home/u/.config/MonkeyAI'), join('/home/u/.config/MonkeyAI', 'browser-extension'))
})

test('publishAppImageExtension copies the whole extension and records the version', () => {
  const f = fixture()
  try {
    publishAppImageExtension(f.source, f.target, '1')
    assert.equal(readFileSync(join(f.target, 'manifest.json'), 'utf8'), '{"key":"abc"}\n')
    assert.equal(readFileSync(join(f.target, 'worker.js'), 'utf8'), 'connect()\n')
    assert.equal(readFileSync(join(f.target, 'icons/16.png'), 'utf8'), 'png')
    assert.equal(readFileSync(join(f.target, '.appimage-extension'), 'utf8'), '1')
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('publishAppImageExtension skips an unchanged version', () => {
  const f = fixture()
  try {
    publishAppImageExtension(f.source, f.target, '1')
    writeFileSync(join(f.target, 'keep.txt'), 'keep')
    publishAppImageExtension(f.source, f.target, '1')
    assert.equal(existsSync(join(f.target, 'keep.txt')), true)
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('publishAppImageExtension replaces an older copy without deleting the directory', () => {
  const f = fixture()
  try {
    publishAppImageExtension(f.source, f.target, '1')
    const before = statSync(f.target).ino
    writeFileSync(join(f.target, 'stale.js'), 'old\n')
    writeFileSync(join(f.source, 'added.js'), 'new\n')
    publishAppImageExtension(f.source, f.target, '2')
    assert.equal(existsSync(join(f.target, 'stale.js')), false)
    assert.equal(readFileSync(join(f.target, 'added.js'), 'utf8'), 'new\n')
    assert.equal(readFileSync(join(f.target, '.appimage-extension'), 'utf8'), '2')
    assert.equal(statSync(f.target).ino, before)
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('publishAppImageExtension refuses a non-empty directory it did not write', () => {
  const f = fixture()
  try {
    mkdirSync(f.target, { recursive: true })
    writeFileSync(join(f.target, 'notes.txt'), 'keep\n')
    assert.throws(() => publishAppImageExtension(f.source, f.target, '1'), /extension_directory_not_empty/)
    assert.equal(readFileSync(join(f.target, 'notes.txt'), 'utf8'), 'keep\n')
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('publishAppImageExtension needs a source manifest and repairs a marked copy', () => {
  const f = fixture()
  try {
    rmSync(join(f.source, 'manifest.json'))
    assert.throws(() => publishAppImageExtension(f.source, f.target, '1'), /browser_extension_missing/)

    writeFileSync(join(f.source, 'manifest.json'), '{"key":"abc"}\n')
    publishAppImageExtension(f.source, f.target, '1')
    rmSync(join(f.target, 'manifest.json'))
    publishAppImageExtension(f.source, f.target, '1')
    assert.equal(existsSync(join(f.target, 'manifest.json')), true)
  } finally { rmSync(f.root, { recursive: true, force: true }) }
})
