/**
 * [INPUT]: 依赖 @react-native 的 ESLint 配置。
 * [OUTPUT]: 允许哈希与编码实现里的位运算，其余沿用默认规则。
 * [POS]: 仓库级 lint 配置；no-bitwise 只对密码学工具关闭。
 * [PROTOCOL]: 变更时更新此头部，然后检查 docs/IMPLEMENTATION-NOTES.md
 */

module.exports = {
  root: true,
  extends: '@react-native',
  overrides: [
    {
      // SHA-256 与 base64url 必须用位运算，否则会慢一个数量级
      files: ['src/lib/encoding.ts', 'src/lib/id.ts', 'src/lib/secure-store.ts'],
      rules: { 'no-bitwise': 'off' },
    },
  ],
};
