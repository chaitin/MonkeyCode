/**
 * [INPUT]: 依赖 src/lib/back-exit 的守卫逻辑。
 * [OUTPUT]: 覆盖「第一次拦截并提示 / 窗口内第二次放行 / 超时重新提示 / 重置」。
 * [POS]: 返回键退出的回归；逻辑写错会导致按一次就退出，或永远退不出。
 * [PROTOCOL]: 只处理「没有可回退页面」的那次按键，路由内的返回不该走这里。
 */

import { EXIT_HINT, EXIT_WINDOW_MS, createBackExitGuard } from '../src/lib/back-exit';

describe('createBackExitGuard', () => {
  /** 可控时钟：每次 step 推进毫秒。 */
  function setup(windowMs?: number) {
    let clock = 1_000_000;
    const onHint = jest.fn();
    const guard = createBackExitGuard({
      onHint,
      windowMs,
      now: () => clock,
    });
    return {
      guard,
      onHint,
      advance(ms: number) {
        clock += ms;
      },
    };
  }

  it('第一次按：拦下并提示', () => {
    const { guard, onHint } = setup();
    expect(guard.handle()).toBe(true);
    expect(onHint).toHaveBeenCalledTimes(1);
  });

  it('窗口内第二次按：放行给系统退出', () => {
    const { guard, advance } = setup();
    guard.handle();
    advance(500);
    expect(guard.handle()).toBe(false);
  });

  it('放行时不重复弹提示', () => {
    const { guard, onHint } = setup();
    guard.handle();
    guard.handle();
    expect(onHint).toHaveBeenCalledTimes(1);
  });

  it('超过窗口再按：重新提示，不算第二次', () => {
    const { guard, onHint, advance } = setup();
    guard.handle();
    advance(EXIT_WINDOW_MS + 1);
    expect(guard.handle()).toBe(true);
    expect(onHint).toHaveBeenCalledTimes(2);
  });

  it('恰好等于窗口仍算第二次（边界含在内）', () => {
    const { guard, advance } = setup();
    guard.handle();
    advance(EXIT_WINDOW_MS);
    expect(guard.handle()).toBe(false);
  });

  it('放行之后状态清空：下一次按又是第一次', () => {
    const { guard, onHint, advance } = setup();
    guard.handle();
    advance(300);
    expect(guard.handle()).toBe(false);
    advance(300);
    expect(guard.handle()).toBe(true);
    expect(onHint).toHaveBeenCalledTimes(2);
  });

  it('reset 之后需要重新按两次', () => {
    const { guard, onHint } = setup();
    guard.handle();
    guard.reset();
    expect(guard.handle()).toBe(true);
    expect(onHint).toHaveBeenCalledTimes(2);
  });

  it('窗口可注入，默认是 2 秒', () => {
    const { guard, advance } = setup(500);
    guard.handle();
    advance(600);
    // 自定义窗口 500ms：600ms 后已超时
    expect(guard.handle()).toBe(true);
    expect(EXIT_WINDOW_MS).toBe(2000);
  });

  it('文案就是「再按一次退出」', () => {
    expect(EXIT_HINT).toBe('再按一次退出');
  });
});
