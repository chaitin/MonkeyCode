// 手机端使用 RN 的 ESLint 8 配置，不能继承上层 Electron 工作区的 flat config。
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
const require = createRequire(import.meta.url);
const result = spawnSync(process.execPath, [join(dirname(require.resolve('eslint/package.json')), 'bin/eslint.js'), 'src', 'tests', '--ext', '.ts', '--ext', '.tsx'], {
  cwd: new URL('..', import.meta.url), env: { ...process.env, ESLINT_USE_FLAT_CONFIG: 'false' }, stdio: 'inherit',
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
