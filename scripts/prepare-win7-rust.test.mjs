/**
 * [INPUT]: 依赖 nightly 清单来源推导与 cargo 镜像配置。
 * [OUTPUT]: 验证镜像优先/官方兜底、非法值忽略，以及显式或南阳理工稀疏索引的取舍。
 * [POS]: Win7 Rust 准备步骤的纯函数回归；不执行 rustup、不发网络请求。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cargoMirrorConfig, nightlyManifestSources } from './prepare-win7-rust.mjs'
import { officeLock } from './rust-win7.mjs'

const official = officeLock.manifestUrl

test('没配镜像时只走官方清单', () => {
  assert.deepEqual(nightlyManifestSources(officeLock, {}), [official])
  assert.deepEqual(nightlyManifestSources(officeLock, { RUSTUP_DIST_SERVER: '  ' }), [official])
})

test('配了 RUSTUP_DIST_SERVER 就先镜像后官方，保留镜像前缀并拼接官方路径', () => {
  const expected = [
    `https://mirror.sjtu.edu.cn/rust-static/dist/${officeLock.channel.replace('nightly-', '')}/channel-rust-nightly.toml`,
    official,
  ]
  assert.deepEqual(nightlyManifestSources(officeLock, { RUSTUP_DIST_SERVER: 'https://mirror.sjtu.edu.cn/rust-static' }), expected)
  // 带尾斜杠与不带尾斜杠等价。
  assert.deepEqual(nightlyManifestSources(officeLock, { RUSTUP_DIST_SERVER: 'https://mirror.sjtu.edu.cn/rust-static/' }), expected)
  // 官方地址与镜像不同，两个来源都留；两边内容逐字节一致，摘要照锁校验。
  assert.notEqual(expected[0], expected[1])
})

test('非法镜像地址忽略，只走官方', () => {
  for (const value of ['not a url', 'mirror.sjtu.edu.cn', '']) {
    assert.deepEqual(nightlyManifestSources(officeLock, { RUSTUP_DIST_SERVER: value }), [official])
  }
})

test('cargo 镜像优先用 CI_CARGO_REGISTRY，否则只在使用上海交大工具链时配置南阳理工稀疏索引', () => {
  assert.equal(
    cargoMirrorConfig({ CI_CARGO_REGISTRY: 'sparse+https://rsproxy.cn/index/' }),
    '[source.crates-io]\nreplace-with = "mirror"\n\n[source.mirror]\nregistry = "sparse+https://rsproxy.cn/index/"\n\n[registries.mirror]\nindex = "sparse+https://rsproxy.cn/index/"\n',
  )
  // 显式索引优先于 RUSTUP_DIST_SERVER 推导；workflow 默认就是这种组合。
  assert.equal(
    cargoMirrorConfig({ CI_CARGO_REGISTRY: 'sparse+https://mirror.nyist.edu.cn/crates.io-index/', RUSTUP_DIST_SERVER: 'https://static.rust-lang.org' }),
    '[source.crates-io]\nreplace-with = "mirror"\n\n[source.mirror]\nregistry = "sparse+https://mirror.nyist.edu.cn/crates.io-index/"\n\n[registries.mirror]\nindex = "sparse+https://mirror.nyist.edu.cn/crates.io-index/"\n',
  )
  assert.equal(
    cargoMirrorConfig({ RUSTUP_DIST_SERVER: 'https://mirror.sjtu.edu.cn/rust-static' }),
    '[source.crates-io]\nreplace-with = "mirror"\n\n[source.mirror]\nregistry = "sparse+https://mirror.nyist.edu.cn/crates.io-index/"\n\n[registries.mirror]\nindex = "sparse+https://mirror.nyist.edu.cn/crates.io-index/"\n',
  )
  // 空白值视同没传。
  assert.equal(
    cargoMirrorConfig({ CI_CARGO_REGISTRY: '  ', RUSTUP_DIST_SERVER: 'https://mirror.sjtu.edu.cn/rust-static' }),
    '[source.crates-io]\nreplace-with = "mirror"\n\n[source.mirror]\nregistry = "sparse+https://mirror.nyist.edu.cn/crates.io-index/"\n\n[registries.mirror]\nindex = "sparse+https://mirror.nyist.edu.cn/crates.io-index/"\n',
  )
  // 其他镜像不猜索引路径。
  assert.equal(cargoMirrorConfig({ RUSTUP_DIST_SERVER: 'https://static.rust-lang.org' }), '')
  assert.equal(cargoMirrorConfig({}), '')
})
