#!/usr/bin/env node
/**
 * [INPUT]: 依赖 package.json 的默认版本号与 scripts/rn.mjs（Metro 打包入口）。
 * [OUTPUT]: 注入应用级构建模式与版本号，同步三端原生清单，产出鸿蒙安装包。
 * [POS]: 鸿蒙构建的唯一入口；替代直接拼 `bundle-harmony` 与 `hvigorw`。
 * [PROTOCOL]: 应用模式（dev/prod）与 Metro 的 debug/release 正交：
 *   - `--mode`：应用内功能开关，prod 隐藏只对开发/内测开放的入口；
 *   - `--metro-dev`：只决定 JS 是否压缩，默认 false（release bundle）。
 *   默认打 release bundle，保证安装包里自带 JS，装完不依赖 Metro。
 *
 *   本脚本只管鸿蒙的构建与安装包；Android 走 `gradlew assembleRelease`，
 *   不入参环境变量时应用模式是 dev、版本号也不变——但那一步的清单同步
 *   已经在这里做掉了（syncNativeVersions 同时写 android 与 ios），
 *   所以推荐顺序是「先 pnpm build，再打 Android 包」。
 *
 * 用法：
 *   node scripts/build.mjs                         # 鸿蒙 prod 包（默认）
 *   node scripts/build.mjs --mode dev              # 开发模式界面 + release bundle
 *   node scripts/build.mjs --version 1.2.0         # 指定版本号并同步原生清单
 *   node scripts/build.mjs --bundle-only           # 只出 JS bundle，不跑 hvigor
 *   node scripts/build.mjs --metro-dev             # 调试用：JS 不压缩
 *   node scripts/build.mjs --no-sync-native        # 不改原生清单
 *
 *   环境变量：APP_BUILD_MODE / APP_VERSION 由本脚本写入子进程，
 *   再由 babel.config.js 内联进 JS（见 src/build.ts）。
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { patchRnohWebSocket } from './patch-rnoh-websocket.mjs';

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const pkg = JSON.parse(readFileSync(join(projectRoot, '../apps/desktop/package.json'), 'utf8'));
const { versionCodeOf } = await import('../../scripts/version-format.mjs');

const USAGE = `用法: node scripts/build.mjs [选项]

选项：
  --mode dev|prod         应用构建模式（默认 prod；prod 隐藏「项目」tab）
  --version <x.y.z>       应用版本号（默认 package.json 的 version）
  --version-code <n>      原生 versionCode（默认按版本号算出）
  --metro-dev             不压缩 JS、保留开发警告（默认关闭）
  --bundle-only           只生成 JS bundle，不构建安装包
  --no-reset-cache        复用车载缓存（默认每次构建重置）
  --no-sync-native        不同步 android / ios / harmony 原生清单
  --help                  显示本说明`;

/* ---------------- 参数 ---------------- */

function parseArgs(argv) {
  const options = {};
  const flags = new Set();

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) fail(`无法识别的参数：${arg}`);

    const eq = arg.indexOf('=');
    if (eq !== -1) {
      options[arg.slice(2, eq)] = arg.slice(eq + 1);
      continue;
    }

    const name = arg.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      options[name] = next;
      i += 1;
    } else {
      flags.add(name);
    }
  }

  return { options, flags };
}

function fail(message) {
  console.error(`\n构建失败：${message}\n`);
  process.exit(1);
}

const { options, flags } = parseArgs(process.argv.slice(2));

if (flags.has('help')) {
  console.log(USAGE);
  process.exit(0);
}

const knownOptions = new Set(['mode', 'version', 'version-code']);
for (const name of Object.keys(options)) {
  if (!knownOptions.has(name)) fail(`无法识别的选项 --${name}\n\n${USAGE}`);
}

const knownFlags = new Set([
  'metro-dev',
  'bundle-only',
  'no-reset-cache',
  'no-sync-native',
  'help',
]);
for (const name of flags) {
  if (!knownFlags.has(name)) fail(`无法识别的选项 --${name}\n\n${USAGE}`);
}

const mode = options.mode ?? 'prod';
if (mode !== 'dev' && mode !== 'prod') {
  fail(`--mode 只能是 dev 或 prod，收到 ${mode}`);
}

const version = (options.version ?? pkg.version ?? '').trim();
const versionPattern = /^(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?$/;
const versionMatch = versionPattern.exec(version);
if (!versionMatch) {
  fail(
    `版本号必须是 x.y.z 形式（可带 -beta.1 后缀），收到 ${JSON.stringify(version)}`,
  );
}

const versionCode =
  options['version-code'] !== undefined
    ? parseVersionCode(options['version-code'])
    : versionCodeOf(version);

const metroDev = flags.has('metro-dev');
const bundleOnly = flags.has('bundle-only');
const resetCache = !flags.has('no-reset-cache');
const syncNative = !flags.has('no-sync-native');

function parseVersionCode(raw) {
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value <= 0) {
    fail(`--version-code 必须是正整数，收到 ${JSON.stringify(raw)}`);
  }
  return value;
}

/* ---------------- 原生清单 ---------------- */

/**
 * 只改版本字段，保留各清单原有的格式与注释。
 *
 * 三端版本必须一致：JS 上报（client_version）、应用信息页、安装包版本
 * 读的是同一个值。任何一处匹配不到都直接失败，避免静默发出旧版本包。
 */
function syncNativeVersions() {
  const targets = [
    {
      file: 'harmony/AppScope/app.json5',
      patches: [
        {
          pattern: /("versionName"\s*:\s*")[^"]*(")/,
          replacement: `$1${version}$2`,
          label: 'versionName',
        },
        {
          pattern: /("versionCode"\s*:\s*)\d+/,
          replacement: `$1${versionCode}`,
          label: 'versionCode',
        },
      ],
    },
    {
      file: 'android/app/build.gradle',
      patches: [
        {
          pattern: /versionCode\s+\d+/,
          replacement: `versionCode ${versionCode}`,
          label: 'versionCode',
        },
        {
          pattern: /versionName\s+"[^"]*"/,
          replacement: `versionName "${version}"`,
          label: 'versionName',
        },
      ],
    },
    {
      file: 'ios/MonkeyAI.xcodeproj/project.pbxproj',
      patches: [
        {
          pattern: /CURRENT_PROJECT_VERSION = [^;]+;/g,
          replacement: `CURRENT_PROJECT_VERSION = ${versionCode};`,
          label: 'CURRENT_PROJECT_VERSION',
        },
        {
          pattern: /MARKETING_VERSION = [^;]+;/g,
          replacement: `MARKETING_VERSION = ${version};`,
          label: 'MARKETING_VERSION',
        },
      ],
    },
  ];

  for (const target of targets) {
    const file = join(projectRoot, target.file);
    if (!existsSync(file)) fail(`找不到原生清单：${target.file}`);

    let text = readFileSync(file, 'utf8');
    if (target.file === 'harmony/AppScope/app.json5' && process.env.OHOS_BUNDLE_NAME) {
      text = text.replace(/("bundleName"\s*:\s*)"[^"]*"/, (_, prefix) => prefix + JSON.stringify(process.env.OHOS_BUNDLE_NAME.trim()));
    }
    for (const patch of target.patches) {
      if (!patch.pattern.test(text)) {
        fail(`${target.file} 里找不到 ${patch.label}，拒绝发出未注入版本号的包`);
      }
      text = text.replace(patch.pattern, patch.replacement);
    }
    writeFileSync(file, text);
    console.log(`  同步版本 → ${target.file}`);
  }
}

/* ---------------- 执行 ---------------- */

const env = {
  ...process.env,
  APP_BUILD_MODE: mode,
  APP_VERSION: version,
};

function run(command, args, cwd = projectRoot) {
  console.log(`\n> ${command} ${args.join(' ')}`);
  const result = spawnSync(command, args, {
    cwd,
    env,
    stdio: 'inherit',
    // Windows 上 hvigorw / ohpm 是 .cmd / .bat，必须交给 shell 解析
    shell: process.platform === 'win32',
  });

  if (result.error) fail(`无法启动 ${command}：${result.error.message}`);
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function main() {
  console.log('\nMonkeyAI 移动端构建');
  console.log(`  目标平台   : harmony`);
  console.log(`  应用模式   : ${mode}${mode === 'prod' ? '（隐藏「项目」tab）' : ''}`);
  console.log(`  应用版本   : ${version} (${versionCode})`);
  console.log(`  Metro      : ${metroDev ? 'debug（不压缩）' : 'release（压缩，内嵌 JS）'}`);
  console.log(`  原生清单   : ${syncNative ? '同步' : '跳过'}`);

  if (syncNative) syncNativeVersions();

  const hbc = join(projectRoot, 'harmony/entry/src/main/resources/rawfile/hermes_bundle.hbc');
  // RNOH CLI 某些失败只打印错误但返回 0；删除旧 bundle 并检查字节码，不能只信退出码。
  rmSync(hbc, { force: true });
  rmSync(join(projectRoot, 'harmony/entry/src/main/resources/rawfile/bundle.harmony.js'), { force: true });

  run(process.execPath, [
    'scripts/rn.mjs',
    'bundle-harmony',
    '--js-engine',
    'hermes',
    '--dev',
    metroDev ? 'true' : 'false',
    ...(resetCache ? ['--reset-cache'] : []),
  ]);

  if (!existsSync(hbc) || !readFileSync(hbc).subarray(0, 8).equals(Buffer.from('c61fbc03c103191f', 'hex'))) {
    fail('未生成有效 Hermes 字节码，停止原生构建，拒绝输出无法离线启动的包');
  }

  if (bundleOnly) {
    console.log('\nJS bundle 已生成（--bundle-only，跳过安装包构建）。');
    return;
  }

  run('ohpm', ['install'], join(projectRoot, 'harmony'));

  /*
    ohpm install 会把 har 重新解包，覆盖掉 oh_modules 里的改动，所以补丁必须在它之后。
    放在 hvigorw 之前是因为 hvigor 编译的就是这份解包出来的 .ts。
  */
  const patched = patchRnohWebSocket(projectRoot);
  console.log(`  ${patched.changed ? '已注入' : '已存在'} RNOH WebSocket supportOriginPort`);

  run(
    'hvigorw',
    [
      'assembleHap',
      '--mode',
      'module',
      '-p',
      'product=default',
      '-p',
      'buildMode=release',
      '--no-daemon',
    ],
    join(projectRoot, 'harmony'),
  );

  console.log('\n构建完成。安装包在 harmony/entry/build/default/outputs/default/ 下。');
}

main();
