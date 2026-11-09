#!/usr/bin/env node
/**
 * [INPUT]: 依赖 @react-native-community/cli 与 @react-native-oh/react-native-harmony-cli。
 * [OUTPUT]: 用 Node 直接调 RN CLI，按需注入 HERMES_V1_ENABLED。
 * [POS]: 鸿蒙打包入口；替代 shell 里的 `VAR=x cmd` 写法（Windows 不支持）。
 * [PROTOCOL]: HERMES_V1_ENABLED 决定 hermesc 的查找路径，
 *             见 @react-native-oh/react-native-harmony-cli 的 HERMESC_PATH_PREFIX。
 *
 * 用法：
 *   node scripts/rn.mjs bundle-harmony --dev
 *   node scripts/rn.mjs bundle-harmony --js-engine hermes
 *   node scripts/rn.mjs start
 *
 * 为什么需要它：
 *   鸿蒙 CLI 里 `isHermesV1Enabled = process.env.HERMES_V1_ENABLED === 'true'`，
 *   为真时才去 node_modules/hermes-compiler/hermesc 找 hermesc（新版路径），
 *   为假则去 node_modules/react-native/sdks/hermesc（旧版路径，本项目没有）。
 *   package.json 的 scripts 里若写 `HERMES_V1_ENABLED=true cmd`，Windows 的
 *   cmd.exe 不认这种前缀赋值，所以统一收敛到这个脚本里设置环境变量。
 */

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));

/** 需要在 Hermes V1 语义下运行的子命令。 */
const HERMES_V1_COMMANDS = new Set(['bundle-harmony']);

const args = process.argv.slice(2);
if (args.length === 0) {
  console.error('用法: node scripts/rn.mjs <command> [args...]');
  process.exit(2);
}

const [command, ...rest] = args;
if (command === 'bundle-harmony' && !rest.includes('--hermesc-dir')) {
  // pnpm 严格布局下 hermes-compiler 是 RN 的传递依赖，不保证出现在项目顶层。
  const rnRequire = createRequire(require.resolve('react-native/package.json', { paths: [projectRoot] }));
  rest.push('--hermesc-dir', join(dirname(rnRequire.resolve('hermes-compiler/package.json')), 'hermesc'));
}

// 定位 RN CLI。pnpm 的 node_modules/.bin 是 shell 包装脚本，
// 在 Windows 上不可直接 spawn，所以直接解析包内的 cli.js。
let cliPath;
try {
  cliPath = require.resolve('react-native/cli.js', { paths: [projectRoot] });
} catch {
  console.error('找不到 react-native/cli.js，请先执行 pnpm install');
  process.exit(2);
}

const env = { ...process.env };
if (HERMES_V1_COMMANDS.has(command)) {
  env.HERMES_V1_ENABLED = 'true';
}

const child = spawn(process.execPath, [cliPath, command, ...rest], {
  cwd: projectRoot,
  env,
  stdio: 'inherit',
});

child.on('error', error => {
  console.error(`无法启动 RN CLI: ${error.message}`);
  process.exit(1);
});

child.on('exit', code => {
  process.exit(code ?? 1);
});
