/**
 * [INPUT]: 依赖 src/lib/time 的绝对时间格式化。
 * [OUTPUT]: 校验不依赖 Intl、输出固定形状、非法输入返回空串。
 * [POS]: 鸿蒙未实现 Intl 日期格式化的回归测试（设置页曾显示
 *        「dateFormat not implemented」）。
 */
import { dateTimeText } from '../src/lib/time';

it('格式化为 YYYY-MM-DD HH:mm:ss 且不依赖 Intl', () => {
  // 2026-11-13 08:05:09 本机时区
  const at = new Date(2026, 10, 13, 8, 5, 9).getTime();
  expect(dateTimeText(at)).toBe('2026-11-13 08:05:09');
});

it('月日时分秒补零', () => {
  const at = new Date(2026, 0, 2, 3, 4, 5).getTime();
  expect(dateTimeText(at)).toBe('2026-01-02 03:04:05');
});

it('非法时间戳返回空串，由调用方决定占位', () => {
  expect(dateTimeText(0)).toBe('');
  expect(dateTimeText(-1)).toBe('');
  expect(dateTimeText(Number.NaN)).toBe('');
  expect(dateTimeText(Number.POSITIVE_INFINITY)).toBe('');
});
