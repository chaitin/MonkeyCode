import { taskStatusDotColor } from '../src/components/DrawerTasks';
import { makeTheme } from '../src/ui/theme';
import type { SessionStatus } from '../src/types';

it.each(['light', 'dark'] as const)('%s 主题按执行状态区分圆点颜色', mode => {
  const theme = makeTheme(mode);
  const cases: [SessionStatus, string][] = [
    ['created', theme.color.textMuted],
    ['running', theme.color.primary],
    ['idle', theme.color.success],
    ['interrupted', theme.color.warning],
    ['error', theme.color.danger],
  ];
  for (const [status, color] of cases) {
    expect(taskStatusDotColor(status, false, theme)).toBe(color);
    expect(taskStatusDotColor(status, true, theme)).toBe(theme.color.primary);
  }
});
