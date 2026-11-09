/**
 * [INPUT]: 依赖 RNOH 的 MonkeyKeychain TurboModule（见 harmony/.../keychain/）。
 * [OUTPUT]: 提供与 react-native-keychain 同形的四个方法：set / get / reset / has。
 * [POS]: 凭据存储的平台边界；src/lib/secure-store.ts 只从这里取，不判断平台。
 * [PROTOCOL]:
 *   1. 形状必须与 react-native-keychain 一致（KeychainLike），
 *      这样 secure-store 里那份逻辑三端共用，下游不用改。
 *   2. Android / iOS 直接转发 react-native-keychain；鸿蒙走自己的模块。
 *   3. **鸿蒙不能再被当成「没有密钥库」**：之前 isUnsupportedPlatform 把 harmony
 *      一并拒绝了，登录直接抛 secure_store_unavailable。现在鸿蒙有 ASSET 实现。
 */

import { Platform, TurboModuleRegistry } from 'react-native';

import { createLogger } from '../lib/log';

const log = createLogger('keychain');

/** 原生模块名；必须与 ArkTS 侧 MonkeyKeychainTurboModule.NAME 逐字一致。 */
export const HARMONY_KEYCHAIN_MODULE = 'MonkeyKeychain';

export interface KeychainResult {
  service: string;
  storage: string;
}

export interface KeychainEntry {
  username: string;
  password: string;
  service: string;
}

/** 与 react-native-keychain 的对外形状一致，secure-store 用它做类型约束。 */
export interface KeychainApi {
  setGenericPassword(
    username: string,
    password: string,
    options?: { service?: string },
  ): Promise<false | KeychainResult>;
  getGenericPassword(options?: {
    service?: string;
  }): Promise<false | KeychainEntry>;
  resetGenericPassword(options?: { service?: string }): Promise<boolean>;
  hasGenericPassword(options?: { service?: string }): Promise<boolean>;
  getAllGenericPasswordServices?(): Promise<string[]>;
}

interface HarmonyKeychainModule {
  setGenericPassword(
    username: string,
    password: string,
    service: string,
  ): Promise<KeychainResult>;
  getGenericPassword(
    service: string,
  ): Promise<KeychainEntry | false>;
  resetGenericPassword(service: string): Promise<boolean>;
  hasGenericPassword(service: string): Promise<boolean>;
}

/** Platform.OS 的类型里没有 'harmony'，取成字符串再比较。 */
export function isHarmony(): boolean {
  return String(Platform.OS) === 'harmony';
}

/** 默认服务名；与 react-native-keychain 不传 service 时的行为对齐。 */
const DEFAULT_SERVICE = 'com.monkeyai.control.default';

function harmonyModule(): HarmonyKeychainModule | null {
  try {
    const module = TurboModuleRegistry.get(HARMONY_KEYCHAIN_MODULE) as
      | HarmonyKeychainModule
      | null;
    return module && typeof module.getGenericPassword === 'function' ? module : null;
  } catch (error) {
    log.warn('取鸿蒙密钥库模块失败', { error: String(error) });
    return null;
  }
}

/**
 * 鸿蒙实现：把可选的 service 摊平成必填参数。
 *
 * service 是 ASSET 的别名，不传时用默认名——与 react-native-keychain
 * 不传 service 时的默认服务名一致，这样两份实现的语义可以对上。
 */
function harmonyKeychain(module: HarmonyKeychainModule): KeychainApi {
  return {
    async setGenericPassword(username, password, options) {
      try {
        return await module.setGenericPassword(
          username,
          password,
          options?.service ?? DEFAULT_SERVICE,
        );
      } catch (error) {
        // 写失败要让上层看到：secure-store 会把它转成 SecureStoreUnavailableError，
        // 静默成功会让用户以为登录态存下来了
        log.error('写入关键资产失败', { error: String(error) });
        throw error;
      }
    },
    async getGenericPassword(options) {
      try {
        return await module.getGenericPassword(options?.service ?? DEFAULT_SERVICE);
      } catch (error) {
        log.warn('读取关键资产失败', { error: String(error) });
        return false;
      }
    },
    async resetGenericPassword(options) {
      try {
        return await module.resetGenericPassword(options?.service ?? DEFAULT_SERVICE);
      } catch (error) {
        log.warn('删除关键资产失败', { error: String(error) });
        return false;
      }
    },
    async hasGenericPassword(options) {
      try {
        return await module.hasGenericPassword(options?.service ?? DEFAULT_SERVICE);
      } catch (error) {
        log.warn('探测关键资产失败', { error: String(error) });
        return false;
      }
    },
  };
}

/** Android / iOS：转发 react-native-keychain（保持原有行为不变）。 */
function systemKeychain(): KeychainApi {
  // 动态 require：鸿蒙上这个包没有原生实现，静态引入会在初始化时就触碰它
  const keychain = require('react-native-keychain') as KeychainApi;
  return keychain;
}

let resolved: KeychainApi | undefined;

/**
 * 当前平台的密钥库实现。
 *
 * 鸿蒙模块缺失时返回 null（而不是退回空实现）：让 secure-store 明确报
 * secure_store_unavailable，比默默把 token 写进明文更安全。
 */
export function platformKeychain(): KeychainApi | null {
  if (resolved) return resolved;
  if (isHarmony()) {
    const module = harmonyModule();
    if (!module) {
      log.error('鸿蒙密钥库模块未注册，凭据无法保存');
      return null;
    }
    resolved = harmonyKeychain(module);
    return resolved;
  }
  resolved = systemKeychain();
  return resolved;
}

/** 测试用：清掉缓存。 */
export function resetKeychainForTests(): void {
  resolved = undefined;
}
