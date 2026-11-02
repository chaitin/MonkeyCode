/**
 * [INPUT]: 依赖 src/ui/home-scroll 的注册表。
 * [OUTPUT]: 覆盖「点当前 tab 回到顶部」的注册、注销与回调。
 * [POS]: 真机 bug 的回归——只归零共享滚动量会让标题浮到列表中间，
 *        必须由列表自己滚回去（见 home-scroll.ts 的 PROTOCOL 第 2 条）。
 */

import {
  registerTabScrollToTop,
  resetTabScrollRegistryForTests,
  scrollTabToTop,
  tabScrollY,
  resetHomeScrollY,
} from '../src/ui/home-scroll';

afterEach(() => resetTabScrollRegistryForTests());

describe('点当前 tab 回到顶部', () => {
  it('切换到设置只归零设置页，不改变退场任务页的折叠量', () => {
    tabScrollY('tasks').setValue(180);
    tabScrollY('settings').setValue(90);
    resetHomeScrollY('settings');
    expect((tabScrollY('tasks') as any).__getValue()).toBe(180);
    expect((tabScrollY('settings') as any).__getValue()).toBe(0);
    expect(tabScrollY('tasks')).not.toBe(tabScrollY('settings'));
    resetHomeScrollY('tasks');
  });
  it('没注册时返回 false，调用方不会误以为已经滚过', () => {
    expect(scrollTabToTop('tasks')).toBe(false);
  });

  it('注册后调用对应页面，返回 true', () => {
    const toTop = jest.fn();
    registerTabScrollToTop('tasks', toTop);

    expect(scrollTabToTop('tasks')).toBe(true);
    expect(toTop).toHaveBeenCalledTimes(1);
  });

  it('三个 tab 各自独立，不会互相串', () => {
    const tasks = jest.fn();
    const settings = jest.fn();
    registerTabScrollToTop('tasks', tasks);
    registerTabScrollToTop('settings', settings);

    scrollTabToTop('settings');
    expect(settings).toHaveBeenCalledTimes(1);
    expect(tasks).not.toHaveBeenCalled();
  });

  it('注销后不再调用', () => {
    const toTop = jest.fn();
    const unregister = registerTabScrollToTop('projects', toTop);
    unregister();

    expect(scrollTabToTop('projects')).toBe(false);
    expect(toTop).not.toHaveBeenCalled();
  });

  /*
    原生栈里旧页面可能比新页面晚卸载。旧页面的注销不能把
    新页面刚登记的回调清掉，否则「回到顶部」会静默失效。
  */
  it('旧页面晚注销时不误清新页面的回调', () => {
    const oldPage = jest.fn();
    const newPage = jest.fn();
    const unregisterOld = registerTabScrollToTop('tasks', oldPage);
    registerTabScrollToTop('tasks', newPage);

    unregisterOld();

    expect(scrollTabToTop('tasks')).toBe(true);
    expect(newPage).toHaveBeenCalledTimes(1);
    expect(oldPage).not.toHaveBeenCalled();
  });
});
