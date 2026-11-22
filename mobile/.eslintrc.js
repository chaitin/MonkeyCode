/**
 * [INPUT]: 依赖 @react-native 的 ESLint 配置。
 * [OUTPUT]: RN lint、移动端语义文字规范和编码/UTF-8 解码工具的位运算例外。
 * [POS]: 仓库级 lint 配置；no-bitwise 只对密码学工具关闭。
 * [PROTOCOL]: 变更时更新此头部，然后检查 docs/IMPLEMENTATION-NOTES.md
 */

module.exports = {
  root: true,
  extends: '@react-native',
  overrides: [
    {
      files: [
        'src/screens/**/*.tsx',
        'src/components/**/*.tsx',
        'src/ui/**/*.tsx',
      ],
      excludedFiles: [
        'src/components/Avatar.tsx',
        'src/components/ModelIcon.tsx',
      ],
      rules: {
        'no-restricted-syntax': [
          'error',
          {
            selector:
              'Property[key.name=/^(fontSize|lineHeight|fontWeight|fontFamily|letterSpacing)$/]',
            message:
              '文字样式请使用 theme.typography 的完整语义角色；新增角色需同步 docs/TYPOGRAPHY.md。',
          },
          {
            selector:
              'Property[key.value=/^(fontSize|lineHeight|fontWeight|fontFamily|letterSpacing)$/]',
            message: '文字样式请使用 theme.typography 的完整语义角色。',
          },
          {
            selector:
              'MemberExpression[object.name="theme"][property.name=/^(font|lineHeight|weight)$/]',
            message:
              '界面文字及测量请使用 theme.typography，避免旧字号刻度和局部加减。',
          },
        ],
      },
    },
    {
      // SHA-256、base64url 与 UTF-8 解码必须用位运算，否则会慢一个数量级
      files: [
        'src/api/file-target.ts',
        'src/lib/encoding.ts',
        'src/lib/id.ts',
        'src/lib/secure-store.ts',
      ],
      rules: { 'no-bitwise': 'off' },
    },
  ],
};
