/**
 * [INPUT]: 依赖 Babel 在打包时内联的 `process.env.APP_BUILD_MODE` / `APP_VERSION`。
 * [OUTPUT]: 应用构建模式与版本号的只读视图，供界面与上报统一读取。
 * [POS]: 全应用唯一的构建信息入口；不要在别处再硬编码版本号或判断生产环境。
 * [PROTOCOL]: 构建模式与 Metro 的 debug/release 是两件事：
 *   - `--dev false` 只决定 JS 是否压缩、是否保留开发警告；
 *   - `--mode dev|prod` 决定应用内的功能开关（见 `pnpm build --mode`）。
 *
 *   未注入时按 dev 处理：`pnpm start` / `pnpm dev` 直接跑 Metro 也必须是
 *   完整的开发界面，不能因为忘了设环境变量就隐藏「项目」tab。
 *   打包脚本 `scripts/build.mjs` 显式写入这两个变量。
 */

export type AppBuildMode = 'dev' | 'prod';

/** 构建模式；只有显式注入 `prod` 才算生产包。 */
export const APP_BUILD_MODE: AppBuildMode =
  process.env.APP_BUILD_MODE === 'prod' ? 'prod' : 'dev';

/** 生产构建：隐藏只对开发/内测开放的能力。 */
export const IS_PROD_BUILD = APP_BUILD_MODE === 'prod';

/**
 * 应用版本号。
 *
 * 优先用构建脚本注入的值（与三端原生清单同一次写入），
 * 直接跑 Metro 时退回 `0.0.0-dev`，避免开发界面显示一个不存在的发版号。
 */
export const APP_VERSION: string =
  process.env.APP_VERSION && process.env.APP_VERSION.trim().length > 0
    ? process.env.APP_VERSION.trim()
    : '0.0.0-dev';

/** 公开更新目录（不含 release.json）；Babel 补末尾斜杠，空值表示未启用 OTA。 */
export const APP_RELEASE_URL: string = process.env.APP_RELEASE_URL || '';
