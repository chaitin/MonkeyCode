/**
 * [INPUT]: 依赖 React Native Babel preset 与 package.json 的默认版本号。
 * [OUTPUT]: 把 `process.env.APP_BUILD_MODE` / `APP_VERSION` 内联成字面量，
 *           保证 Hermes 里不依赖 Node 的 process 实现。
 * [POS]: JS 构建的基础配置；构建模式由 scripts/build.mjs 注入。
 * [PROTOCOL]: 这两个变量不能只靠 Metro 的 `process.env` 兼容层：
 *   RN 生产包里 process 只保证 NODE_ENV，自定义变量会变成 undefined。
 *   所以必须在转译阶段替换掉；改变量名时同步 src/build.ts。
 *
 *   缓存键带上模式与版本：`--reset-cache` 之外再加一道保险，
 *   避免切 dev/prod 后命中上一次的 Babel 结果。
 */

const pkg = require('../apps/desktop/package.json');
const { profileSource } = require('../scripts/ota-source.cjs');
const { mobileBrandJson, fingerprint } = require('./scripts/oem-build.cjs');

function inlineAppBuildEnv(types, APP_BUILD_MODE, APP_VERSION, APP_RELEASE_URL, APP_OEM_JSON) {
  const values = {
    APP_BUILD_MODE,
    APP_VERSION,
    APP_RELEASE_URL,
    APP_OEM_JSON,
  };

  return {
    name: 'inline-app-build-env',
    visitor: {
      MemberExpression(path) {
        if (path.node.computed) return;

        // 只替换读取：`process.env.X = ...` 与 `process.env.X++` 的左侧不能被换掉。
        if (
          path.parentPath.isAssignmentExpression() &&
          path.parentPath.node.left === path.node
        ) {
          return;
        }
        if (path.parentPath.isUpdateExpression()) return;
        if (path.parentPath.isUnaryExpression({ operator: 'delete' })) return;

        // 只处理 `process.env.<NAME>`：先确认外层对象就是 process.env。
        const env = path.node.object;
        if (!types.isMemberExpression(env)) return;
        if (!types.isIdentifier(env.object, { name: 'process' })) return;
        if (!types.isIdentifier(env.property, { name: 'env' })) return;

        const name = path.node.property;
        if (!types.isIdentifier(name)) return;
        if (!Object.prototype.hasOwnProperty.call(values, name.name)) return;

        path.replaceWith(types.stringLiteral(values[name.name]));
      },
    },
  };
}

module.exports = function configureBabel(api) {
  /*
    环境变量在进程启动时固定：Metro / Jest 每个构建进程只加载一次配置。
    切换模式由 scripts/build.mjs 重新起进程，并带 --reset-cache
    让 Metro 不复用上一次的转译结果；这里的缓存键是第二道保险。
  */
  const APP_BUILD_MODE =
    process.env.APP_BUILD_MODE === 'prod' ? 'prod' : 'dev';
  const APP_VERSION =
    process.env.APP_VERSION && process.env.APP_VERSION.trim().length > 0
      ? process.env.APP_VERSION.trim()
      : pkg.version;
  const selected = profileSource();
  let APP_RELEASE_URL = selected === undefined ? (process.env.APP_RELEASE_URL || '').trim() : selected || '';
  if (APP_RELEASE_URL) {
    const url = new URL(APP_RELEASE_URL);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || /\/release(?:-(?:android|ios|harmonyos))?\.json\/?$/.test(url.pathname)) {
      throw new Error('APP_RELEASE_URL 必须是无凭据、查询参数或片段的 HTTPS 目录地址，不要带更新文件名');
    }
    APP_RELEASE_URL = url.href.endsWith('/') ? url.href : `${url.href}/`;
  }
  if (selected === undefined && process.env.APP_OTA_REQUIRED === '1' && !APP_RELEASE_URL) {
    throw new Error('正式 tag 构建必须配置 APP_RELEASE_URL');
  }

  /*
    OEM 也参与缓存键：换品牌后沿用上一次的转译结果，装出来还是旧名字。
    地址或策略可能是同长度替换，指纹需要覆盖完整常量。
  */
  const APP_OEM_JSON = mobileBrandJson();
  const oemFingerprint = fingerprint(APP_OEM_JSON);
  api.cache.invalidate(() => `${APP_BUILD_MODE}:${APP_VERSION}:${APP_RELEASE_URL}:${oemFingerprint}`);

  return {
    presets: ['module:@react-native/babel-preset'],
    plugins: [
      props => inlineAppBuildEnv(props.types, APP_BUILD_MODE, APP_VERSION, APP_RELEASE_URL, APP_OEM_JSON),
      // Must be last: transforms HeroUI's UI-thread animation callbacks.
      'react-native-worklets/plugin',
    ],
  };
};
