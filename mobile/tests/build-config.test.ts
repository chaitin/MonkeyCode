import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

import { APP_BUILD_MODE, APP_VERSION, APP_RELEASE_URL, IS_PROD_BUILD } from '../src/build';

const projectRoot = join(__dirname, '..');
const pkg = require('../../apps/desktop/package.json') as { version: string };

/**
 * 在独立进程里转译探针代码。
 *
 * Babel 的配置文件缓存按进程隔离，同一进程内改环境变量不会让配置重新求值；
 * 真实构建也是「一个构建一个进程」，所以这里用子进程模拟。
 */
function inlineBuildEnv(env: {
  mode?: string;
  version?: string;
  releaseUrl?: string;
  required?: string;
  profile?: string;
}): string {
  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  delete childEnv.APP_BUILD_MODE;
  delete childEnv.APP_VERSION;
  delete childEnv.APP_RELEASE_URL;
  delete childEnv.APP_OTA_REQUIRED;
  delete childEnv.MONKEYAI_OEM_PROFILE;
  if (env.profile) childEnv.MONKEYAI_OEM_PROFILE = env.profile;
  if (env.mode !== undefined) childEnv.APP_BUILD_MODE = env.mode;
  if (env.version !== undefined) childEnv.APP_VERSION = env.version;
  if (env.releaseUrl !== undefined) childEnv.APP_RELEASE_URL = env.releaseUrl;
  if (env.required !== undefined) childEnv.APP_OTA_REQUIRED = env.required;

  const script = `
    const { transformSync } = require('@babel/core');
    const { join } = require('node:path');
    const root = process.cwd();
    const result = transformSync(
      'export const mode = process.env.APP_BUILD_MODE;\\n' +
      'export const version = process.env.APP_VERSION;\\n' +
      'export const releaseUrl = process.env.APP_RELEASE_URL;',
      {
        filename: join(root, 'src', 'build-env-probe.ts'),
        configFile: join(root, 'babel.config.js'),
        babelrc: false,
      },
    );
    process.stdout.write(result && result.code ? result.code : '');
  `;

  return execFileSync(process.execPath, ['-e', script], {
    cwd: projectRoot,
    env: childEnv,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

it('注入 prod 与版本号后，process.env 访问被替换成字面量', () => {
  const code = inlineBuildEnv({ mode: 'prod', version: '1.2.3' });
  expect(code).not.toContain('process.env.APP_BUILD_MODE');
  expect(code).not.toContain('process.env.APP_VERSION');
  expect(code).toContain('"prod"');
  expect(code).toContain('"1.2.3"');
});

it('未注入时按 dev 与 package.json 版本处理', () => {
  const code = inlineBuildEnv({});
  expect(code).not.toContain('process.env.APP_BUILD_MODE');
  expect(code).toContain('"dev"');
  expect(code).toContain(`"${pkg.version}"`);
});

it('未注入的运行时视图是 dev，开发界面不会被误当成生产包', () => {
  expect(APP_BUILD_MODE).toBe('dev');
  expect(IS_PROD_BUILD).toBe(false);
  expect(APP_VERSION).toBe(pkg.version);
  expect(APP_RELEASE_URL).toBe('');
});

it('公开更新 URL 被内联，tag 必须配置，普通 prod 测试包可以不启用 OTA', () => {
  const url = 'https://download.example.invalid/mobile/';
  expect(inlineBuildEnv({ releaseUrl: url, required: '1' })).toContain(JSON.stringify(url));
  expect(inlineBuildEnv({ releaseUrl: url.slice(0, -1) })).toContain(JSON.stringify(url));
  expect(inlineBuildEnv({ releaseUrl: 'https://example.invalid' })).toContain('"https://example.invalid/"');
  expect(inlineBuildEnv({ mode: 'prod' })).not.toContain('process.env.APP_RELEASE_URL');
  expect(() => inlineBuildEnv({ required: '1' })).toThrow();
  for (const profile of ['default', 'chaitin-tavern']) {
    const code = inlineBuildEnv({ profile, releaseUrl: url, required: '1' });
    expect(code).not.toContain(url);
    expect(code).toMatch(/releaseUrls*=s*""/);
  }
  for (const invalid of ['http://example.invalid/mobile/', 'https://u:p@example.invalid/mobile/', 'https://example.invalid/mobile/?key=a', 'https://example.invalid/mobile/#x', 'https://example.invalid/mobile/release.json', 'https://example.invalid/mobile/release.json/', 'https://example.invalid/mobile/release-android.json', 'https://example.invalid/mobile/release-ios.json/']) {
    expect(() => inlineBuildEnv({ releaseUrl: invalid })).toThrow();
  }
});
