const path = require('node:path');
const { profileSource } = require('../scripts/ota-source.cjs');
const { mobileBrandJson, mobileMedia, fingerprint } = require('./scripts/oem-build.cjs');
const media = mobileMedia();
const fallbackImage = path.resolve(__dirname, 'assets/splash-icon.png');
const {mergeConfig, getDefaultConfig} = require('@react-native/metro-config');
const {withUniwindConfig} = require('uniwind/metro');
const {
  createHarmonyMetroConfig,
} = require('@react-native-oh/react-native-harmony/metro.config');

/**
 * 鸿蒙端 `react-native-screens` 的重定向。
 *
 * 背景：`@react-native-ohos/react-native-screens@4.9.1` 在上游 `react-native-screens@4.17.1`
 * 之上做移植，它自己的组件用 `src/specs/*NativeComponent`，但复用的上游组件
 * （`react-native-screens/src/components/*`）会 import 上游的 `src/fabric/*NativeComponent`，
 * 于是同一个原生组件名被 `codegenNativeComponent` 注册两遍：
 *
 *   Tried to register two views with the same name RNSScreenContentWrapper
 *
 * 后果不是一条警告，而是该模块的 exports 停在半成品状态，
 * native-stack 读 `ScreenStack` 得到 undefined → 打开应用直接「Render Error」。
 *
 * 两边的 spec 内容逐字相同（同一个 native 名字、同样的 NativeProps），
 * 所以这里把上游那份指到鸿蒙包自己的 spec，保证每个组件只注册一次。
 * 只对 harmony 平台生效，Android / iOS 的解析路径不变。
 */
const SCREENS_SPEC_ALIAS = {
  'fabric/ScreenContentWrapperNativeComponent':
    'src/specs/ScreenContentWrapperNativeComponent',
  'fabric/SearchBarNativeComponent': 'src/specs/SearchBarNativeComponent',
};

/** 上游包（非 @react-native-ohos 那份）的目录片段 */
const UPSTREAM_SCREENS = `${path.sep}react-native-screens${path.sep}`;
const HARMONY_SCREENS = `${path.sep}@react-native-ohos${path.sep}react-native-screens${path.sep}`;

function redirectScreensSpec(moduleName, originModulePath) {
  if (!originModulePath) return null;
  if (!originModulePath.includes(UPSTREAM_SCREENS)) return null;
  if (originModulePath.includes(HARMONY_SCREENS)) return null;

  // moduleName 形如 '../fabric/ScreenContentWrapperNativeComponent'
  const normalized = moduleName.replace(/\\/g, '/').replace(/^\.\//, '');
  const key = Object.keys(SCREENS_SPEC_ALIAS).find(
    suffix => normalized === `../${suffix}` || normalized === `./${suffix}`,
  );
  if (!key) return null;

  /*
    返回「包内模块名」而不是绝对路径：扩展名（.ts / .tsx）要交给 Metro 自己解析，
    手拼绝对路径会得到不带扩展名的文件名，Metro 取 SHA-1 时直接失败。
  */
  return `@react-native-ohos/react-native-screens/${SCREENS_SPEC_ALIAS[key]}`;
}

const harmonyConfig = createHarmonyMetroConfig({
  reactNativeHarmonyPackageName: '@react-native-oh/react-native-harmony',
});

/**
 * 包一层 RNOH 的 resolveRequest，而不是直接写 `resolver.resolveRequest`：
 * 那一层负责把 `react-native-screens`、`@react-navigation/native-stack` 等
 * 别名切到鸿蒙移植包，覆盖掉它会让所有鸿蒙适配失效。
 */
const innerResolve = harmonyConfig.resolver?.resolveRequest;

const withScreensFix = {
  ...harmonyConfig,
  resolver: {
    ...harmonyConfig.resolver,
    resolveRequest: (context, moduleName, platform) => {
      if (moduleName === '@oem/home-logo' || moduleName === '@oem/conversation-background') {
        const file = moduleName === '@oem/home-logo' ? media.logo : media.background;
        return context.resolveRequest(context, file ?? fallbackImage, platform);
      }
      if (platform === 'harmony') {
        const redirected = redirectScreensSpec(
          moduleName,
          context.originModulePath,
        );
        if (redirected) {
          return innerResolve
            ? innerResolve(context, redirected, platform)
            : context.resolveRequest(context, redirected, platform);
        }
      }
      return innerResolve
        ? innerResolve(context, moduleName, platform)
        : context.resolveRequest(context, moduleName, platform);
    },
  },
};

/** @type {import("metro-config").MetroConfig} */
const config = {
  // URL 或应用模式变化必须使 Metro 转译缓存失效，不能继续使用旧更新入口。
  cacheVersion: JSON.stringify({ mode: process.env.APP_BUILD_MODE || '', version: process.env.APP_VERSION || '', brand: fingerprint(mobileBrandJson()), media, profileUrl: profileSource(), releaseUrl: process.env.APP_RELEASE_URL || '' }),
  watchFolders: [path.resolve(__dirname, '../packages/protocol'), ...(media.directory ? [media.directory] : [])],
  resolver: {
    // Linked protocol files use the RN Babel transform, whose helpers belong to this app.
    extraNodeModules: {
      // profile 图片位于 mobile/ 之外；Metro 为图片生成的模块也要能找到 RN 的 AssetRegistry。
      'react-native': path.dirname(require.resolve('react-native/package.json')),
      '@babel/runtime': path.dirname(require.resolve('@babel/runtime/package.json')),
    },
  },
  transformer: {
    getTransformOptions: async () => ({
      transform: {
        experimentalImportSupport: false,
        inlineRequires: true,
      },
    }),
  },
};

module.exports = withUniwindConfig(mergeConfig(
  getDefaultConfig(__dirname),
  withScreensFix,
  config,
), { cssEntryFile: './global.css' });
