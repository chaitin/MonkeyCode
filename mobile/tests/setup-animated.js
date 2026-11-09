/**
 * [INPUT]: 在 jest 里替代原生 Animated 模块与时间驱动的动画。
 * [OUTPUT]: 让 useNativeDriver 的动画能在测试环境跑完，不碰原生、不留定时器。
 * [POS]: jest setup 文件；只解决「测试环境没有原生动画模块」这一件事。
 * [PROTOCOL]: 新增需要动画的组件测试时不必再单独 mock；这里的拦截是全局的。
 */

/**
 * RN 的 jest preset 不会自动 mock 原生动画模块。
 * 一旦组件用 `useNativeDriver: true` 启动动画，测试结束后仍有排队的
 * 原生调用，Node 会以「Cannot read properties of null」崩掉整个 run
 * （不是某条测试失败，是进程退出），排查时完全没有指向。
 *
 * 这里把原生模块换成空实现：动画退回 JS 驱动，值照样更新，
 * 但不会去调任何原生方法。
 */
jest.mock('react-native/src/private/animated/NativeAnimatedHelper');

/**
 * 动画在测试里不需要真的等 420ms。
 * 把 timing 改成「start 时立刻跳到终值」，两个作用：
 * 一是测试不用加假定时器，二是运行结束后不会还有 requestAnimationFrame 在排队。
 */
jest.mock('react-native/Libraries/Animated/animations/TimingAnimation', () => {
  const Actual = jest.requireActual(
    'react-native/Libraries/Animated/animations/TimingAnimation',
  ).default;

  class ImmediateTiming extends Actual {
    /**
     * 签名与基类一致：start(fromValue, onUpdate, onEnd, previous, animatedValue)。
     * 不走 requestAnimationFrame，直接把终值交给 onUpdate 并结束。
     * 注意不能跳过 Animation.start 里记录 __active 的那一步，
     * 否则 Animated 会认为动画从未开始，回调不会触发。
     */
    start(fromValue, onUpdate, onEnd) {
      this.__active = true;
      this._fromValue = fromValue;
      this._onUpdate = onUpdate;
      onUpdate(this._toValue);
      this.__notifyAnimationEnd({ finished: true });
      if (typeof onEnd === 'function') onEnd({ finished: true });
    }
  }

  return { __esModule: true, default: ImmediateTiming };
});
