/**
 * [INPUT]: 依赖更新不可用说明规则。
 * [OUTPUT]: 验证鸿蒙把 unconfigured 说成只能从应用商店更新，其余平台保持原文案。
 * [POS]: 设置页与更新弹窗共享文案规则的回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { unavailableMessage } from '../src/features/updates/unavailable.ts'

test('only platforms without a sideload update channel point at the app store', () => {
  assert.equal(unavailableMessage({ state: 'unconfigured' } as any, 'ohos'), 'settings.updates.storeOnly')
  // 有侧载更新通道的平台照旧说「尚未配置更新服务」，换了安装包就能更新
  for (const platform of ['darwin', 'win32', 'linux', 'web'] as const) {
    assert.equal(unavailableMessage({ state: 'unconfigured' } as any, platform), 'settings.updates.unconfigured')
  }
  // 版本本身不支持自动更新时与平台无关，不能改说应用商店
  assert.equal(unavailableMessage({ state: 'unsupported' } as any, 'ohos'), 'settings.updates.unsupported')
  for (const state of ['idle', 'checking', 'available', 'downloading', 'downloaded', 'installing', 'none', 'error'] as const) {
    assert.equal(unavailableMessage({ state } as any, 'ohos'), undefined)
  }
})
