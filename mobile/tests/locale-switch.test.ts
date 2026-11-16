
/**
 * [INPUT]: 依赖 DrawerTasks、SessionRow 与 i18n 核心。
 * [OUTPUT]: 切语言后不重挂载组件，分组标题与状态文案也要跟着变。
 * [POS]: 回归覆盖两个真实缺陷：模块级常量固化文案；useMemo 依赖里漏了语言。
 * [PROTOCOL]: 用 setLocale 直接切语言（不重新挂载），这才是用户在设置里改语言的真实路径。
 */
import { installLocales } from '../src/i18n/locales';
import { setLocale, t } from '../src/i18n';
import { STATUS_TEXT } from '../src/components/SessionRow';
import { groupSessionsByDay } from '../src/lib/session-groups';
import type { SessionSummary } from '../src/types';

installLocales();

function session(id: string, updatedAt: string): SessionSummary {
  return {
    sessionId: id,
    title: id,
    cwd: '/tmp',
    status: 'idle',
    updatedAt,
    isDefaultWorkspace: false,
  } as SessionSummary;
}

afterEach(() => setLocale('zh-CN'));

it('STATUS_TEXT 是取值函数，切语言后不会停在旧语言', () => {
  setLocale('th-TH');
  const before = STATUS_TEXT.idle();
  setLocale('fr-FR');
  const after = STATUS_TEXT.idle();
  expect(after).not.toBe(before);
  expect(after).toBe(t('comp.completed'));
});

it('分组标题随语言变化，不被旧快照固化', () => {
  const items = [session('a', new Date().toISOString())];
  setLocale('th-TH');
  const thTitle = groupSessionsByDay(items)[0].title();
  setLocale('fr-FR');
  const frTitle = groupSessionsByDay(items)[0].title();
  expect(frTitle).not.toBe(thTitle);
  expect(frTitle).toBe(t('groups.today'));
});
