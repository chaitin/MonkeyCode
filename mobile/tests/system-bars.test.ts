import { Platform, processColor } from 'react-native';
import { systemStatusBarProps } from '../src/ui/system-bars';

describe('系统状态栏背景与应用主题', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each([
    [false, '#F3F2F0', 'dark-content'],
    [true, '#0a0a0a', 'light-content'],
  ])('鸿蒙主题 dark=%s：透明底与正确的图标明暗', (dark, bg, style) => {
    jest.replaceProperty(Platform, 'OS', 'harmony' as typeof Platform.OS);
    const props = systemStatusBarProps(dark as boolean, bg as string);
    expect(props.barStyle).toBe(style);
    expect(props.backgroundColor).toBe('transparent');
    // RNOH 的 delegate 经 processColor 后调用原生 setColor，alpha 必须为 0。
    expect(processColor(props.backgroundColor)).toBe(0);
  });

  it('鸿蒙亮暗来回切换不能重新写入实色背景', () => {
    jest.replaceProperty(Platform, 'OS', 'harmony' as typeof Platform.OS);
    for (const dark of [false, true, false]) {
      expect(systemStatusBarProps(dark, dark ? '#0a0a0a' : '#F3F2F0').backgroundColor)
        .toBe('transparent');
    }
  });

  it.each(['android', 'ios'] as const)('%s 保留现有状态栏配置', platform => {
    jest.replaceProperty(Platform, 'OS', platform);
    expect(systemStatusBarProps(false, '#F3F2F0')).toEqual({
      barStyle: 'dark-content', backgroundColor: '#F3F2F0',
    });
    expect(systemStatusBarProps(true, '#0a0a0a')).toEqual({
      barStyle: 'light-content', backgroundColor: '#0a0a0a',
    });
  });
});
