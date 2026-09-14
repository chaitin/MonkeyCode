import tseslint from 'typescript-eslint'

// 只开类型感知的几条规则，目标是抓 tsc 抓不到的一类错误：没有处理的 Promise。
// 风格问题交给 .editorconfig 和 code review，不在这里管；层间依赖由 scripts/check-layers.mjs 管。
// 每个 src 目录都在各自包的 tsconfig 里，projectService 会按最近的 tsconfig 取类型信息。
export default [
  {
    // apps/web/test 不在任何 tsconfig 项目里（测试直接由 Node 剥离类型运行），拿不到类型信息，暂不纳入
    ignores: ['**/node_modules/**', '**/dist/**', '**/out/**', '**/.turbo/**', 'vendor/**', 'build/**', '**/*.d.ts', 'apps/web/test/**'],
  },
  {
    files: ['apps/*/src/**/*.{ts,tsx}', 'packages/*/src/**/*.{ts,tsx}'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: {
      // 忘记 await 或 .catch 的 Promise 会变成未处理的拒绝；`void promise` 表示有意不等待，允许
      '@typescript-eslint/no-floating-promises': ['error', {
        // node:test 的 test()/describe() 返回 Promise 只是为了让调用方能等待，顶层直接调用是它的用法
        allowForKnownSafeCalls: [{ from: 'package', package: 'node:test', name: ['test', 'it', 'describe', 'suite'] }],
      }],
      // 把 async 函数当同步回调传给不认返回值的地方（事件处理器、forEach）会吞掉错误；JSX 属性除外，那是常见写法
      '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: { attributes: false } }],
      // await 一个不是 Promise 的值通常是漏了调用
      '@typescript-eslint/await-thenable': 'error',
    },
  },
  {
    // 测试里给临时 HTTP 服务传 async 处理器是常见写法，处理器抛错会直接让测试进程失败，不会被吞掉
    files: ['**/*.test.ts', '**/*.test.tsx'],
    rules: { '@typescript-eslint/no-misused-promises': 'off' },
  },
]
