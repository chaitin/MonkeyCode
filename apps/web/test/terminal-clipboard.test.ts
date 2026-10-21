import { test } from 'node:test'
import assert from 'node:assert/strict'
import { terminalShortcut, terminalShortcutLabel, type TerminalClipboardAction } from '../src/features/workspace/terminal-clipboard.ts'

const ACTIONS: TerminalClipboardAction[] = ['copy', 'paste', 'selectAll']
type Mods = Partial<{ meta: boolean; ctrl: boolean; shift: boolean; alt: boolean }>
const key = (code: string, mods: Mods = {}, type = 'keydown') => ({
  type, code, key: mods.shift ? code.slice(3) : code.slice(3).toLowerCase(),
  metaKey: mods.meta ?? false, ctrlKey: mods.ctrl ?? false, shiftKey: mods.shift ?? false, altKey: mods.alt ?? false,
})

test('macOS copies and pastes with Cmd and leaves everything else to xterm', () => {
  assert.equal(terminalShortcut(key('KeyC', { meta: true }), 'darwin', true), 'copy')
  assert.equal(terminalShortcut(key('KeyC', { meta: true }), 'darwin', false), 'copy', 'Cmd+C without a selection is swallowed rather than sent to the shell')
  assert.equal(terminalShortcut(key('KeyV', { meta: true }), 'darwin', false), 'paste')
  assert.equal(terminalShortcut(key('KeyC', { ctrl: true }), 'darwin', true), null, 'Ctrl+C keeps interrupting')
  assert.equal(terminalShortcut(key('KeyC', { meta: true, shift: true }), 'darwin', true), null)
  assert.equal(terminalShortcut(key('KeyC', { meta: true, alt: true }), 'darwin', true), null)
  assert.equal(terminalShortcut(key('KeyA', { meta: true }), 'darwin', true), null, 'xterm handles Cmd+A itself')
  assert.equal(terminalShortcut(key('KeyK', { meta: true }), 'darwin', false), 'clear', 'Cmd+K clears like Terminal and iTerm instead of falling through to the app search')
  assert.equal(terminalShortcut(key('KeyC', { meta: true }, 'keyup'), 'darwin', true), null)
  assert.equal(terminalShortcut(key('KeyC', { meta: true }, 'keypress'), 'darwin', true), null)
})

test('Windows follows Windows Terminal: Ctrl+C copies only with a selection, Ctrl+V pastes, Ctrl+Shift always works', () => {
  assert.equal(terminalShortcut(key('KeyC', { ctrl: true }), 'win32', true), 'copy')
  assert.equal(terminalShortcut(key('KeyC', { ctrl: true }), 'win32', false), null)
  assert.equal(terminalShortcut(key('KeyV', { ctrl: true }), 'win32', false), 'paste')
  assert.equal(terminalShortcut(key('KeyC', { ctrl: true, shift: true }), 'win32', false), 'copy')
  assert.equal(terminalShortcut(key('KeyV', { ctrl: true, shift: true }), 'win32', false), 'paste')
  assert.equal(terminalShortcut(key('KeyA', { ctrl: true, shift: true }), 'win32', false), 'selectAll')
  assert.equal(terminalShortcut(key('KeyA', { ctrl: true }), 'win32', true), null, 'Ctrl+A stays a shell binding')
  assert.equal(terminalShortcut(key('KeyK', { ctrl: true }), 'win32', false), null, 'Ctrl+K stays the shell kill-line')
  assert.equal(terminalShortcut(key('KeyC', { meta: true }), 'win32', true), null)
})

test('Linux keeps Ctrl+C and Ctrl+V for the shell and uses Ctrl+Shift for the clipboard', () => {
  assert.equal(terminalShortcut(key('KeyC', { ctrl: true }), 'linux', true), null)
  assert.equal(terminalShortcut(key('KeyV', { ctrl: true }), 'linux', true), null)
  assert.equal(terminalShortcut(key('KeyC', { ctrl: true, shift: true }), 'linux', true), 'copy')
  assert.equal(terminalShortcut(key('KeyV', { ctrl: true, shift: true }), 'linux', true), 'paste')
  assert.equal(terminalShortcut(key('KeyA', { ctrl: true, shift: true }), 'linux', true), 'selectAll')
  assert.equal(terminalShortcut(key('KeyX', { ctrl: true, shift: true }), 'linux', true), null)
  assert.equal(terminalShortcut(key('KeyK', { ctrl: true }), 'linux', false), null, 'Ctrl+K stays the shell kill-line')
  assert.equal(terminalShortcut(key('KeyV', { ctrl: true, shift: true, meta: true }), 'linux', true), null)
})

test('letters resolve by physical key so non-Latin layouts still copy, falling back to the key value', () => {
  assert.equal(terminalShortcut({ ...key('KeyC', { meta: true }), key: 'с' }, 'darwin', true), 'copy')
  assert.equal(terminalShortcut({ ...key('KeyC', { meta: true }), code: '' }, 'darwin', true), 'copy')
  assert.equal(terminalShortcut({ ...key('KeyC', { meta: true }), code: 'KeyX' }, 'darwin', true), null)
  assert.equal(terminalShortcut({ ...key('KeyC', { meta: true }), code: '', key: 'Enter' }, 'darwin', true), null)
})

test('menu shortcut labels match the platform bindings', () => {
  assert.deepEqual(ACTIONS.map((action) => terminalShortcutLabel(action, 'darwin')), ['⌘C', '⌘V', '⌘A'])
  assert.deepEqual(ACTIONS.map((action) => terminalShortcutLabel(action, 'win32')), ['Ctrl+C', 'Ctrl+V', 'Ctrl+Shift+A'])
  assert.deepEqual(ACTIONS.map((action) => terminalShortcutLabel(action, 'linux')), ['Ctrl+Shift+C', 'Ctrl+Shift+V', 'Ctrl+Shift+A'])
  // 清屏只有 macOS 有快捷键，其他平台的 Ctrl+K 归 shell
  assert.deepEqual(['darwin', 'win32', 'linux'].map((platform) => terminalShortcutLabel('clear', platform as 'darwin')), ['⌘K', null, null])
})
