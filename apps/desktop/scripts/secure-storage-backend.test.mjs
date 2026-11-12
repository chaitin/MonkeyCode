/**
 * [INPUT]: 只依赖纯数据模块，不加载 Electron 与真实密钥库。
 * [OUTPUT]: 验证后端白名单与菜单入口 --password-store 的判断规则。
 * [POS]: 密钥库后端边界的回归；判断只看传入的探测结果。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { KEYRING_BACKENDS, keyringSwitch, desktopEntryPasswordStore, recognizedDesktop, startupPasswordStore } from '../src/main/secure-storage-backend.ts'

test('only Electron keyring backends count as usable, in either spelling', () => {
  assert.deepEqual(KEYRING_BACKENDS, ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'])
  for (const value of ['gnome_libsecret', 'gnome-libsecret', 'kwallet', 'kwallet5', 'kwallet6', ' GNOME-LIBSECRET ']) {
    assert.ok(keyringSwitch(value), value)
  }
  for (const value of ['', 'basic', 'basic_text', 'unknown', 'kwalletd6']) assert.equal(keyringSwitch(value), null, value)
})

test('startup injection stays out of desktops Chromium already recognizes', () => {
  for (const marker of ['GNOME', 'ubuntu:GNOME', 'pop:GNOME', 'KDE', 'plasma', 'X-Cinnamon', 'LXDE', 'Deepin']) {
    assert.equal(recognizedDesktop([marker]), true, marker)
  }
  for (const markers of [[], ['Hyprland'], ['sway'], ['i3'], ['Hyprland', 'hyprland'], ['unknown:thing']]) {
    assert.equal(recognizedDesktop(markers), false, markers.join(' / ') || '(空)')
  }
  const running = 'gnome-libsecret'
  assert.equal(startupPasswordStore({ wsl: false, desktops: ['KDE'], running }), null)
  assert.equal(startupPasswordStore({ wsl: true, desktops: ['GNOME'], running }), null, '完整桌面会话仍由 Chromium 选')
})

test('startup injection needs a keyring that is actually running, but WSL keeps its fallback', () => {
  assert.equal(startupPasswordStore({ wsl: false, desktops: ['Hyprland'], running: 'gnome-libsecret' }), 'gnome-libsecret')
  assert.equal(startupPasswordStore({ wsl: false, desktops: ['Hyprland'], running: 'kwallet6' }), 'kwallet6')
  assert.equal(startupPasswordStore({ wsl: false, desktops: ['Hyprland'], running: null }), null, '没有运行证据就不猜后端')
  assert.equal(startupPasswordStore({ wsl: false, desktops: ['Hyprland'], running: 'basic_text' }), null, '不是密钥库后端不算证据')
  assert.equal(startupPasswordStore({ wsl: true, desktops: [], running: null }), 'gnome-libsecret', 'WSL 没有桌面会话，历来显式指定')
})

test('menu entries only pin a backend when Chromium cannot pick a keyring on its own', () => {
  const gnome = { gnomeKeyring: true, kwallet: null }
  assert.equal(desktopEntryPasswordStore('gnome_libsecret', '', gnome), null, '已自动选到密钥库就不加')
  assert.equal(desktopEntryPasswordStore('kwallet6', '', gnome), null)
  assert.equal(desktopEntryPasswordStore('basic_text', '', gnome), 'gnome-libsecret', '落到 basic_text 且装有密钥库才显式指定')
  assert.equal(desktopEntryPasswordStore('unknown', '', gnome), 'gnome-libsecret')
  assert.equal(desktopEntryPasswordStore('basic_text', 'kwallet5', gnome), 'kwallet5', '本次启动靠显式后端工作，照抄进菜单入口')
  assert.equal(desktopEntryPasswordStore('gnome_libsecret', 'gnome-libsecret', gnome), 'gnome-libsecret', '显式参数优先于自动选择')
  assert.equal(desktopEntryPasswordStore('basic_text', 'basic', gnome), 'gnome-libsecret', 'basic 不是密钥库后端，按回落规则处理')
  assert.equal(desktopEntryPasswordStore('basic_text', '', { gnomeKeyring: false, kwallet: 'kwallet6' }), 'kwallet6', '只有 KWallet 时用它的版本')
  assert.equal(desktopEntryPasswordStore('basic_text', '', { gnomeKeyring: false, kwallet: null }), null, '组件都没装时不写参数')
})
