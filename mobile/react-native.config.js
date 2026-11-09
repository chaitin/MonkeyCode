/**
 * [INPUT]: 依赖 RN CLI 的 autolinking 配置约定。
 * [OUTPUT]: 声明哪些 npm 包不参与某个平台的原生链接。
 * [POS]: 构建期配置，不参与运行时逻辑。
 * [PROTOCOL]: 只写「必须排除」的例外，并写清原因；默认行为一律不覆盖。
 */

module.exports = {
  dependencies: {
    /*
      鸿蒙移植包带一份完整的 Android 实现（org.linusu.RNGetRandomValuesModule），
      而 Android 侧已经由 react-native-get-random-values@2.0.0 提供同一批类。
      两个都链接时 mergeDexRelease 会报：
        Type org.linusu.BuildConfig is defined multiple times
      移植包只服务鸿蒙（走 oh-package.json5，不经 RN CLI），
      所以这里把它的 Android 链接摘掉，对鸿蒙无影响。
    */
    '@react-native-ohos/react-native-get-random-values': {
      platforms: { android: null },
    },
  },
};
