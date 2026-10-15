/**
 * [INPUT]: 依赖 typescript-eslint、各包 tsconfig 与源码和测试目录。
 * [OUTPUT]: 提供类型感知的 Promise 规则，排除依赖与生成目录。
 * [POS]: 工作区共享 lint 配置；同一 tsconfig 的源码与测试复用 Project Service。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import tseslint from 'typescript-eslint'

// 只开类型感知的几条规则，目标是抓 tsc 抓不到的一类错误：没有处理的 Promise。
// 风格问题交给 .editorconfig 和 code review，不在这里管；层间依赖由 scripts/check-layers.mjs 管。
// 每个 src 目录都在各自包的 tsconfig 里，projectService 会按最近的 tsconfig 取类型信息；
// 已被主 tsconfig 收录的测试也走 projectService，避免为同一项目重复创建类型缓存。
// Web 和浏览器扩展的测试各用 tsconfig.test.json，保留各自的类型环境。

const rules = {
  // 忘记 await 或 .catch 的 Promise 会变成未处理的拒绝；`void promise` 表示有意不等待，允许
  '@typescript-eslint/no-floating-promises': ['error', {
    // node:test 的 test()/describe() 返回 Promise 只是为了让调用方能等待，顶层直接调用是它的用法
    allowForKnownSafeCalls: [{ from: 'package', package: 'node:test', name: ['test', 'it', 'describe', 'suite'] }],
  }],
  // 把 async 函数当同步回调传给不认返回值的地方（事件处理器、forEach）会吞掉错误；JSX 属性除外，那是常见写法
  '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: { attributes: false } }],
  // await 一个不是 Promise 的值通常是漏了调用
  '@typescript-eslint/await-thenable': 'error',
}

export default [
  {
    ignores: ['**/node_modules/**', '**/dist/**', '**/dist-win7/**', '**/dist-dev/**', '**/out/**', '**/.turbo/**', '**/.cache/**', '**/coverage/**', '**/.monkeyai/**', 'vendor/**', 'build/**', '**/*.d.ts'],
  },
  {
    files: [
      'apps/*/src/**/*.{ts,tsx}', 'packages/*/src/**/*.{ts,tsx}',
      'apps/design-provider/test/**/*.ts',
      'packages/contract/test/**/*.ts', 'packages/contract/engine/**/*.ts', 'packages/contract/scripts/**/*.ts',
    ],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules,
  },
  {
    files: ['apps/web/test/**/*.ts'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { project: ['apps/web/tsconfig.test.json'], tsconfigRootDir: import.meta.dirname },
    },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules,
  },
  {
    files: ['apps/browser-extension/test/**/*.ts'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { project: ['apps/browser-extension/tsconfig.test.json'], tsconfigRootDir: import.meta.dirname },
    },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules,
  },
  {
    // 测试里给临时 HTTP 服务传 async 处理器是常见写法，处理器抛错会直接让测试进程失败，不会被吞掉
    files: ['**/*.test.ts', '**/*.test.tsx'],
    rules: { '@typescript-eslint/no-misused-promises': 'off' },
  },
]
