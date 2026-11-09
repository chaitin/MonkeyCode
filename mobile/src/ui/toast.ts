/**
 * [INPUT]: 依赖 Android 内置的 ToastAndroid、鸿蒙 RNOH 的 ToastAndroid TurboModule。
 * [OUTPUT]: showToast(message) 与供兜底渲染注册的 setToastHost。
 * [POS]: 全应用唯一的轻提示入口；短、无需确认、不给用户选择。
 * [PROTOCOL]: 系统通道优先；只有都不可用时才走应用内兜底。
 */

import { Platform, ToastAndroid, TurboModuleRegistry } from 'react-native';

import { createLogger } from '../lib/log';

const log = createLogger('toast');

/**
 * 鸿蒙侧的原生 ToastAndroid 模块。
 *
 * RNOH（@rnoh/react-native-openharmony）实现了名为 ToastAndroid 的 TurboModule，
 * 内部调 promptAction.showToast，也就是鸿蒙的系统 toast。
 *
 * 但 @react-native-oh/react-native-harmony 的 JS 侧没有 ToastAndroid.harmony.js，
 * 在鸿蒙上 `import { ToastAndroid }` 会落到一个自引用的占位文件，拿不到实现。
 * 所以这里绕开 JS 封装，直接向 TurboModuleRegistry 要原生模块。
 */
interface NativeToastAndroid {
  show(message: string, duration: number): void;
}

/**
 * 取当前平台。
 *
 * Platform.OS 的类型来自 react-native，只有 ios/android/windows/macos/web。
 * 鸿蒙跑的是 RNOH 的另一份实现，运行时返回 'harmony'，类型里没有，
 * 所以取出成字符串再比较，避免 TS 报「不可能相等」。
 *
 * 每次都读而不是存成模块级常量：成本是一次属性访问，
 * 但让测试能切换平台，不必重置整个模块注册表。
 */
function os(): string {
  return Platform.OS;
}

/** 与 ToastAndroid.SHORT 一致；RNOH 的实现也是按毫秒传给 promptAction。 */
const SHORT_MS = 2000;

/** 取鸿蒙侧原生模块；拿不到返回 null。 */
function harmonyToast(): NativeToastAndroid | null {
  try {
    /*
      TurboModuleRegistry.get 的类型参数要求 extends TurboModule，
      而鸿蒙模块只有 show 一个方法、没有 TurboModule 的运行时标记。
      这里按结构取，不做类型断言到 TurboModule——否则编译期就要伪造一堆字段。
    */
    const module = TurboModuleRegistry.get('ToastAndroid') as
      | NativeToastAndroid
      | null;
    return module && typeof module.show === 'function' ? module : null;
  } catch (error) {
    log.warn('取鸿蒙 ToastAndroid 模块失败', { error: String(error) });
    return null;
  }
}

/** 系统 toast 是否可用。 */
function systemToast(message: string): boolean {
  if (os() === 'android') {
    // 官方 JS 封装，直接映射到 android.widget.Toast
    ToastAndroid.show(message, ToastAndroid.SHORT);
    return true;
  }

  if (os() === 'harmony') {
    const module = harmonyToast();
    if (!module) return false;
    try {
      module.show(message, SHORT_MS);
      return true;
    } catch (error) {
      log.warn('鸿蒙 toast 调用失败', { error: String(error) });
      return false;
    }
  }

  return false;
}

/** 应用内兜底渲染的回调；由 InAppToast 注册。 */
type ToastHost = (message: string) => void;

let host: ToastHost | null = null;

/**
 * 注册应用内兜底渲染。
 *
 * 传 null 注销。只在最外层挂一次；多个 host 会重复显示同一个提示。
 */
export function setToastHost(next: ToastHost | null): void {
  host = next;
}

/**
 * 弹一条轻提示。
 *
 * @param message 文案；保持短句，系统 toast 不换行且几秒后自动消失
 *
 * 降级顺序：系统 toast → 应用内兜底。两条都不可用时只写日志，
 * 不抛错——提示失败不该影响用户正在做的操作。
 */
export function showToast(message: string): void {
  if (systemToast(message)) return;

  if (host) {
    host(message);
    return;
  }

  log.info('没有可用的 toast 通道', { message, platform: Platform.OS });
}
