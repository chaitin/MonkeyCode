import { chmodSync, existsSync, readdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

// node-pty 1.1 的 npm 预构建包未保留 macOS spawn-helper 的执行位。
// 在安装阶段修复，保证开发环境和 asar.unpacked 里的打包产物都可执行。
const require = createRequire(import.meta.url)
const root = dirname(require.resolve('node-pty/package.json'))
const prebuilds = join(root, 'prebuilds')
const directories = ['build/Release', 'build/Debug', ...(existsSync(prebuilds) ? readdirSync(prebuilds).map(name => `prebuilds/${name}`) : [])]
for (const directory of directories) {
  const helper = join(root, directory, 'spawn-helper')
  if (existsSync(helper)) chmodSync(helper, statSync(helper).mode | 0o111)
}
