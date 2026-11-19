/**
 * [INPUT]: 依赖 src/i18n 的 hasKey 与九份语言资源，扫描 src/ 与 App.tsx 的 t() 字面量，
 *          以及 tests/i18n-key-allowlist.json 里的历史缺键基线。
 * [OUTPUT]: 断言代码里出现的每个字面量键在简中字典里都存在；新增缺键失败，清单未收敛也失败。
 * [POS]: i18n 的第二道防线；tests/i18n.test.ts 管「九种语言之间对齐」，
 *        这里管「代码里的键是否真的写了」。
 * [PROTOCOL]:
 *   1. t() 缺键时原样返回键名（src/i18n/index.ts 的 return key），
 *      于是界面直接显示 `chat.loading` 这种字符串——线上才发现，肉眼扫不出来。
 *      这类问题由本文件拦住。
 *   2. 只查字面量：`t(\`ns.${x}\`)` 这类动态拼接无法静态枚举，跳过。
 *   3. 历史缺失记在 allowlist 里（照 scripts/layer-allowlist.json 的先例）：
 *      **清单只能缩小**——修好一个键却没从清单删掉，第二次断言会失败。
 *      这样存量问题不会烂着，也不会因为一次红几十条而被整体忽略。
 *   4. 只对 DEFAULT_LOCALE（zh-CN）取键，九语言对齐由 i18n.test.ts 负责。
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { DEFAULT_LOCALE, hasKey } from '../src/i18n';
import { installLocales } from '../src/i18n/locales';

const projectRoot = join(__dirname, '..');

/** 已知缺键的基线；只允许缩小。 */
const allowlist: string[] = JSON.parse(
  readFileSync(join(__dirname, 'i18n-key-allowlist.json'), 'utf8'),
);

beforeAll(() => {
  installLocales();
});

/** 递归收集 .ts/.tsx 源文件。 */
function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      // 测试与原生工程不参与界面文案
      if (['node_modules', 'tests', '__tests__'].includes(entry)) continue;
      sourceFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(entry) && !entry.endsWith('.test.ts')) {
      out.push(full);
    }
  }
  return out;
}

/**
 * 取出文件里所有 t('literal') 的键。
 *
 * 用正则而不是 AST：这里只关心「字面量调用」这一种形态，正则足够且不引入解析器依赖。
 *
 * 要排除两种非完整键：
 * - 模板字符串 `t(\`ns.${x}\`)`：反引号，天然不匹配
 * - 前缀拼接 `t('palette.' + key)`：字面量以点结尾，只是前缀，不是键
 */
export function literalKeys(source: string): string[] {
  const keys: string[] = [];
  const pattern = /\bt\(\s*'([^'\\]+)'/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    // 以点结尾的是拼接前缀，拼出来的键无法静态枚举
    if (match[1].endsWith('.')) continue;
    keys.push(match[1]);
  }
  return keys;
}

/** 扫描全仓，返回 key → 出现位置（用于失败时给出可执行的信息）。 */
function missingKeys(): Map<string, string[]> {
  const files = [...sourceFiles(join(projectRoot, 'src')), join(projectRoot, 'App.tsx')];
  const missing = new Map<string, string[]>();

  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    for (const key of literalKeys(source)) {
      if (hasKey(key, DEFAULT_LOCALE)) continue;
      const relative = file.slice(projectRoot.length + 1);
      const list = missing.get(key) ?? [];
      list.push(relative);
      missing.set(key, list);
    }
  }
  return missing;
}

it('新增的 t() 缺键必须为零', () => {
  const allowed = new Set(allowlist);
  const fresh = [...missingKeys().entries()].filter(([key]) => !allowed.has(key));

  // 把键与出现位置一起列出，修的时候不用再全局搜一遍
  const report = fresh
    .map(([key, places]) => `  ${key}  ← ${[...new Set(places)].join(', ')}`)
    .join('\n');
  expect(report).toBe('');
});

it('allowlist 里的键若已修好，必须从清单删掉', () => {
  const missing = missingKeys();
  // 清单里还写着、但字典其实已经有了 → 说明修完了却没删，清单会越堆越多
  const stale = allowlist.filter(key => !missing.has(key));

  expect(stale.join('\n')).toBe('');
});

it('allowlist 不含重复项', () => {
  expect(new Set(allowlist).size).toBe(allowlist.length);
});

it('literalKeys 只取字面量，跳过模板与变量', () => {
  const sample = [
    "t('a.b')",
    "t('c.d', { x: 1 })",
    't(`e.${name}`)',
    't(variable)',
    't(        "not-single-quote")',
  ].join('\n');
  expect(literalKeys(sample)).toEqual(['a.b', 'c.d']);
});
