/**
 * [INPUT]: 依赖 react-native preset 与 pnpm 的 node_modules 布局。
 * [OUTPUT]: 只跑本仓测试，并正确转译 pnpm 符号链接下的 RN 源码。
 * [POS]: 测试入口配置。
 * [PROTOCOL]: pnpm 把依赖放在 node_modules/.pnpm/<pkg>@<ver>/node_modules/<pkg>/，
 *             默认 transformIgnorePatterns 会把 RN 自带的 ESM 源码当成第三方忽略掉。
 */

module.exports = {
  preset: 'react-native',
  // Linked protocol sources live outside mobile; Babel helpers still belong to this RN app.
  moduleNameMapper: {
    '^@babel/runtime/(.*)$': '<rootDir>/node_modules/@babel/runtime/$1',
  },
  // Lucide's public React Native subpaths export ESM .mjs files.
  transform: { '^.+\\.mjs$': 'babel-jest' },
  // 统一处理原生动画模块；没有它，任何 useNativeDriver 的动画都会在
  // 测试结束后把 Node 进程带崩（表现为进程退出，而不是测试失败）。
  setupFiles: [
    '<rootDir>/tests/setup-animated.js',
    'react-native-gesture-handler/jestSetup',
    '<rootDir>/tests/setup-heroui.js',
    // 原生下载/缓存方法在 Node 里没有实现，统一换成直通桩
    '<rootDir>/tests/setup-file-transfer.js',
  ],
  testMatch: [
    '<rootDir>/tests/**/*.test.ts',
    '<rootDir>/tests/**/*.test.tsx',
    '<rootDir>/__tests__/**/*.test.ts',
    '<rootDir>/__tests__/**/*.test.tsx',
  ],
  // pnpm 的包路径有两层 node_modules：
  //   node_modules/.pnpm/react-native@…/node_modules/react-native/…
  // 所以先排除 .pnpm（交给第二层判断），再在第二层 node_modules 后放行需要转译的包。
  transformIgnorePatterns: [
    '(?:^|/)node_modules/(?!\\.pnpm)(?!(react-native|@react-native|@react-navigation|@react-native-community|@react-native-async-storage|react-native-get-random-values|react-native-keychain|react-native-safe-area-context|react-native-screens|react-native-is-edge-to-edge|react-freeze|heroui-native|react-native-reanimated|react-native-worklets|react-native-gesture-handler|react-native-svg|lucide-react-native)/)',
  ],
  testPathIgnorePatterns: [
    '/node_modules/',
    // RNOH 的 oh_modules 带大量第三方测试，与业务无关
    '/harmony/',
    '/android/',
    '/ios/',
    '/tests/manual/',
  ],
};
