/**
 * 从 Xcode 的包版本生成并编译原生启动页；不修改源码模板。
 * 生成文件与输出声明在 Xcode 构建阶段中，避免编译模板时出现时序竞争。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const marker = '$(MARKETING_VERSION)';

export function versionedLaunchScreen(template, version) {
  if (!/^\d+(?:\.\d+){0,2}$/.test(version ?? '')) {
    throw new Error('MARKETING_VERSION 必须是应用包的数字版本号');
  }
  if (template.split(marker).length !== 2) {
    throw new Error('原生启动页必须包含唯一的 MARKETING_VERSION 占位符');
  }
  return template.replace(marker, version);
}

export function buildIOSLaunch(env = process.env) {
  for (const key of ['SRCROOT', 'DERIVED_FILE_DIR', 'TARGET_BUILD_DIR', 'UNLOCALIZED_RESOURCES_FOLDER_PATH', 'MARKETING_VERSION', 'SDKROOT', 'IPHONEOS_DEPLOYMENT_TARGET']) {
    if (!env[key]) throw new Error(`缺少 Xcode 构建变量 ${key}`);
  }
  const source = join(env.SRCROOT, 'MonkeyAI/Base.lproj/MonkeySplashScreen.storyboard');
  const generated = join(env.DERIVED_FILE_DIR, 'MonkeySplashScreen.storyboard');
  const bundle = join(env.TARGET_BUILD_DIR, env.UNLOCALIZED_RESOURCES_FOLDER_PATH);
  const compiled = join(bundle, 'Base.lproj/MonkeySplashScreen.storyboardc');
  const text = versionedLaunchScreen(readFileSync(source, 'utf8'), env.MARKETING_VERSION);
  const changed = !existsSync(generated) || readFileSync(generated, 'utf8') !== text;
  mkdirSync(dirname(generated), { recursive: true });
  mkdirSync(dirname(compiled), { recursive: true });
  if (changed) writeFileSync(generated, text);
  if (changed || !existsSync(compiled)) {
    execFileSync('/usr/bin/xcrun', [
      'ibtool', '--errors', '--warnings', '--notices', '--output-format', 'human-readable-text',
      '--sdk', env.SDKROOT, '--target-device', 'iphone',
      '--minimum-deployment-target', env.IPHONEOS_DEPLOYMENT_TARGET,
      '--module', env.PRODUCT_MODULE_NAME ?? 'MonkeyAI', '--compile', compiled, generated,
    ], { stdio: 'inherit' });
  }
  for (const language of ['zh-Hans', 'zh-Hant']) {
    const output = join(bundle, `${language}.lproj/MonkeySplashScreen.strings`);
    mkdirSync(dirname(output), { recursive: true });
    execFileSync('/usr/bin/plutil', [
      '-convert', 'binary1', '-o', output,
      join(env.SRCROOT, `MonkeyAI/${language}.lproj/MonkeySplashScreen.strings`),
    ]);
  }
  console.log(`iOS launch screen version: v${env.MARKETING_VERSION}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildIOSLaunch();
}
