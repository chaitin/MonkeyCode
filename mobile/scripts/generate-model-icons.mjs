#!/usr/bin/env node
/**
 * [INPUT]: 依赖桌面仓 node_modules 里的 @lobehub/icons-static-svg（MIT）与 sharp。
 * [OUTPUT]: src/assets/models/ 下的 <brand>.png / <brand>-dark.png 与 index.ts。
 * [POS]: 模型品牌图标的一次性生成脚本；产物随代码提交，App 运行时不依赖本脚本。
 * [PROTOCOL]: 增删品牌改下面的 ICONS 再 `pnpm icons:models`；键名必须与
 *             src/lib/model-brand.ts 的规则表对齐。默认从当前工作区 apps/web
 *             解析依赖，可用 MODEL_ICONS_DESKTOP 覆盖；--brand kimi 可只重生成一个品牌。
 *
 * 品牌 logo 在构建期光栅化成 PNG，由 Metro 按 `require('./x.png')` 打进包里，
 * App 运行时不需要上游图标包或图像生成依赖；通用操作图标另由 src/ui/Icon.tsx 管理。
 *
 * 深色版：保留原 alpha，把所有像素的 RGB 换成 #ffffff。OpenAI / Meta 这类
 * 深色 logo 直接放在深色底上会消失，白色剪影则处处可读。
 * Kimi 彩色源为白色字标，浅色版先将白色路径转为黑色，保留蓝色圆点。
 *
 * 用法：
 *   pnpm icons:models [--brand kimi]
 * 需要工作区或 MODEL_ICONS_DESKTOP 指定目录已安装 sharp 与图标包。
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 品牌键 → @lobehub/icons-static-svg 里的文件名。有彩色版一律用彩色版。 */
const ICONS = {
  baichuan: 'baichuan-color',
  claude: 'claude-color',
  cohere: 'cohere-color',
  deepseek: 'deepseek-color',
  doubao: 'doubao-color',
  gemini: 'gemini-color',
  grok: 'grok',
  hunyuan: 'hunyuan-color',
  internlm: 'internlm-color',
  kimi: 'kimi-color',
  meta: 'meta-color',
  minimax: 'minimax-color',
  mistral: 'mistral-color',
  openai: 'openai',
  qwen: 'qwen-color',
  spark: 'spark-color',
  stepfun: 'stepfun-color',
  wenxin: 'wenxin-color',
  yi: 'yi-color',
  zhipu: 'zhipu-color',
};
const brandIndex = process.argv.indexOf('--brand');
const selectedBrand = brandIndex === -1 ? undefined : process.argv[brandIndex + 1];
if (brandIndex !== -1 && !Object.hasOwn(ICONS, selectedBrand ?? '')) {
  throw new Error(`未知品牌：${selectedBrand ?? '缺少 --brand 参数'}`);
}

/** 列表方块 40dp，3 倍图留余量。 */
const SIZE = 144;
/** SVG 的 viewBox 是 24，按 25 倍密度栅格化再缩下来，边缘才不糊。 */
const DENSITY = 600;

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const desktopRoot = resolve(
  process.env.MODEL_ICONS_DESKTOP ?? join(root, '..'),
);
const require = createRequire(join(desktopRoot, 'apps/web/package.json'));
const sharp = require('sharp');
const iconsDir = join(
  dirname(require.resolve('@lobehub/icons-static-svg/package.json')),
  'icons',
);
const { version } = JSON.parse(
  readFileSync(join(iconsDir, '..', 'package.json'), 'utf8'),
);

const outDir = join(root, 'src/assets/models');
mkdirSync(outDir, { recursive: true });

/** 只在内容变化时落盘，重跑不会把未改动的 PNG 变成一堆假改动。 */
function writeIfChanged(file, buffer) {
  if (existsSync(file)) {
    const previous = readFileSync(file);
    if (previous.equals(buffer)) return false;
  }
  writeFileSync(file, buffer);
  return true;
}

/** 白色剪影：保留 alpha，RGB 全换成 255。 */
async function toDark(png) {
  const { data, info } = await sharp(png)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 255;
    data[i + 1] = 255;
    data[i + 2] = 255;
  }
  return sharp(data, {
    raw: { width: info.width, height: info.height, channels: 4 },
  })
    .png()
    .toBuffer();
}

const changes = [];
for (const [brand, file] of Object.entries(ICONS)) {
  if (selectedBrand && brand !== selectedBrand) continue;
  const svgPath = join(iconsDir, `${file}.svg`);
  if (!existsSync(svgPath)) {
    throw new Error(`找不到图标 ${file}.svg（品牌 ${brand}）`);
  }
  const source = readFileSync(svgPath, 'utf8');
  if (/<script|javascript:/i.test(source)) {
    throw new Error(`拒绝栅格化带脚本的 SVG：${file}.svg`);
  }
  // The upstream Kimi mark assumes a dark canvas; only recolor its white letter paths.
  const svg = brand === 'kimi'
    ? source.replace(/\bfill=(['"])#fff(?:fff)?\1/gi, 'fill="#000"')
    : source;

  const colored = await sharp(Buffer.from(svg), { density: DENSITY })
    .resize(SIZE, SIZE, {
      fit: 'contain',
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .png()
    .toBuffer();

  if (writeIfChanged(join(outDir, `${brand}.png`), colored)) {
    changes.push(`${brand}.png`);
  }
  // 深色版从已缩放的彩色图派生，保证两张图逐像素对齐
  if (writeIfChanged(join(outDir, `${brand}-dark.png`), await toDark(colored))) {
    changes.push(`${brand}-dark.png`);
  }
}

/** 生成的 TS 索引；键集合由 `as const` 收成字面量联合。 */
const brands = Object.keys(ICONS).sort();
const lines = [
  '/**',
  ' * [INPUT]: 依赖同目录下的品牌 PNG（由 scripts/generate-model-icons.mjs 生成）。',
  ' * [OUTPUT]: 品牌键 → 图片资源。MODEL_ICONS 是浅色主题配色，MODEL_ICONS_DARK 是白色剪影。',
  ' * [POS]: 模型行首图标的静态资源清单；App 运行时只读这里，不感知上游图标包。',
  ` * [PROTOCOL]: 图标来自 @lobehub/icons-static-svg@${version}（MIT），\`pnpm icons:models\` 重新生成，不要手改。`,
  ' */',
  '',
  '/** 浅色主题配色。Metro 只认字面量 require，不能拼路径。 */',
  'export const MODEL_ICONS = {',
  ...brands.map(brand => `  ${brand}: require('./${brand}.png'),`),
  '} as const;',
  '',
  '/** 图标键：品牌识别结果只能是其中之一。 */',
  'export type ModelBrandKey = keyof typeof MODEL_ICONS;',
  '',
  '/** 白色剪影（深色主题），与 MODEL_ICONS 同键。 */',
  'export const MODEL_ICONS_DARK = {',
  ...brands.map(brand => `  ${brand}: require('./${brand}-dark.png'),`),
  '} as const;',
  '',
];
const indexFile = join(outDir, 'index.ts');
if (writeIfChanged(indexFile, Buffer.from(lines.join('\n'), 'utf8'))) {
  changes.push('index.ts');
}

console.log(
  changes.length > 0
    ? `更新 ${changes.length} 个文件（${brands.length} 个品牌，来自 @lobehub/icons-static-svg@${version}）`
    : `图标无变化（${brands.length} 个品牌）`,
);
