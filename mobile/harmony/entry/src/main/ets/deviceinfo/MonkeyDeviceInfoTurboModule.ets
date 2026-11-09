/**
 * [INPUT]: 依赖 HarmonyOS 的 @ohos.deviceInfo、@ohos.distributedDeviceManager
 *          与 RNOH 的 AnyThreadTurboModule。
 * [OUTPUT]: 向 JS 暴露 getInfo()，返回系统版本、设备名与产品标识。
 * [POS]: 鸿蒙侧唯一的设备信息读取点；src/lib/client-info.ts 通过它填设备上报字段。
 * [PROTOCOL]: 取值与回退顺序对齐桌面端 apps/desktop/src/main/os-info.ts：
 *             版本  displayVersion → distributionOSVersion → incrementalVersion；
 *             设备名 DeviceManager 本地名 → marketName → productModel。
 *             换实现时同步更新本头部，并检查 harmony/README。
 */

import deviceInfo from '@ohos.deviceInfo';
import distributedDeviceManager from '@ohos.distributedDeviceManager';
import {
  AnyThreadTurboModule,
  AnyThreadTurboModuleContext,
} from '@rnoh/react-native-openharmony/ts';

export interface MonkeyDeviceInfo {
  /** harmonyos / openharmony；取自发行版名称，空串回退 openharmony */
  platform: string;
  /** 用户可见的系统版本，如 6.1.0.135 SP57 */
  osVersion: string;
  /** 设备显示名：用户设置的名 → 出厂传播名 → 产品型号 */
  deviceName: string;
  marketName: string;
  productModel: string;
  brand: string;
  /** 首选 ABI，例如 arm64-v8a；deviceInfo.abiList 逗号分隔 */
  arch: string;
}

/**
 * 从 `const.product.software.version` 里取出用户看到的版本。
 *
 * 该值是厂商串，形如 `MNT-W54 6.1.0.135(SP57ENTC302E111R1P3)`；
 * 系统设置「关于本机」显示的是 `6.1.0.135 SP57`，即版本号加上括号里的 SP 补丁号。
 * 与桌面端 parseOhosVersion 逐字一致：版本号格式（2~4 段）与 SP 拼接规则不能各写一套。
 */
export function parseOhosVersion(displayVersion: string, fallback: string): string {
  const match: RegExpExecArray | null = /(\d+(?:\.\d+){2,3})\s*(?:\(SP(\d+))?/.exec(
    displayVersion,
  );
  if (match === null) {
    return fallback;
  }
  const version: string = match[1];
  const patch: string | undefined = match[2];
  return patch !== undefined ? `${version} SP${patch}` : version;
}

/**
 * 用户在系统设置里改过的本机名称。
 *
 * 桌面端走 DeviceManager 的 NDK 接口（只要求 system_basic 的 READ_LOCAL_DEVICE_NAME）；
 * ArkTS 这条接口声明的是 user_grant 的 DISTRIBUTED_DATASYNC，没有授权时抛 201，
 * 这里静默回退 —— 与桌面端一样，拿不到时用出厂传播名，而不是让字段为空。
 */
function localDeviceName(bundleName: string): string {
  let manager: distributedDeviceManager.DeviceManager | undefined = undefined;
  try {
    manager = distributedDeviceManager.createDeviceManager(bundleName);
    const name: string = manager.getLocalDeviceName();
    return typeof name === 'string' ? name.trim() : '';
  } catch (error) {
    return '';
  } finally {
    if (manager !== undefined) {
      try {
        distributedDeviceManager.releaseDeviceManager(manager);
      } catch (error) {
        // 释放失败不影响结果
      }
    }
  }
}

function text(value: string | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** 系统名称：鸿蒙给发行版名（harmonyos / openharmony），与桌面端一致地小写。 */
function systemName(): string {
  return text(deviceInfo.distributionOSName).toLowerCase() || 'openharmony';
}

/** 系统版本：与系统设置「关于本机」显示的一致，解析不出来才退回构建号。 */
export function readOsVersion(): string {
  const display: string = text(deviceInfo.displayVersion);
  const dist: string = text(deviceInfo.distributionOSVersion);
  const incremental: string = text(deviceInfo.incrementalVersion);
  const fallback: string = dist || incremental || text(deviceInfo.osFullName) || 'unknown';
  return parseOhosVersion(display, fallback);
}

/** 设备名：三个来源依次尝试，任何一级拿到非空值就停。 */
export function readDeviceName(bundleName: string): string {
  const local: string = localDeviceName(bundleName);
  if (local !== '') return local;

  const market: string = text(deviceInfo.marketName);
  if (market !== '') return market;

  const model: string = text(deviceInfo.productModel);
  if (model !== '') return model;

  const brand: string = text(deviceInfo.brand);
  return brand !== '' ? brand : 'HarmonyOS Device';
}

/** 首选 ABI：设备信息给的是逗号分隔列表（如 arm64-v8a,armeabi-v7a），取第一个。 */
function readArch(): string {
  const list: string = text(deviceInfo.abiList);
  if (list === '') {
    return 'unknown';
  }
  const first: string = list.split(',')[0];
  return first !== undefined && first.trim() !== '' ? first.trim() : 'unknown';
}

export function readDeviceInfo(bundleName: string): MonkeyDeviceInfo {
  const info: MonkeyDeviceInfo = {
    platform: systemName(),
    osVersion: readOsVersion(),
    deviceName: readDeviceName(bundleName),
    marketName: text(deviceInfo.marketName),
    productModel: text(deviceInfo.productModel),
    brand: text(deviceInfo.brand),
    arch: readArch(),
  };
  return info;
}

export class MonkeyDeviceInfoTurboModule extends AnyThreadTurboModule {
  public static readonly NAME = 'MonkeyDeviceInfo';

  constructor(ctx: AnyThreadTurboModuleContext) {
    super(ctx);
  }

  getInfo(): MonkeyDeviceInfo {
    return readDeviceInfo(this.ctx.uiAbilityContext.abilityInfo.bundleName);
  }
}
