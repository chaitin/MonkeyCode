/**
 * [INPUT]: 依赖 HarmonyOS 的 preferences（应用级键值）
 * [OUTPUT]: 提供 privacyAccepted() 与 acceptPrivacy()，记录用户是否同意过隐私政策
 * [POS]: 首次启动的合规拦截状态；只存一个布尔值，不涉及账号与凭据
 * [PROTOCOL]: 变更时更新此头部，然后检查 harmony/docs/guidelines.md
 */
import { preferences } from '@kit.ArkData';
import { common } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';
import hilog from '@ohos.hilog';

const STORE: string = 'monkeyai_privacy';
const KEY: string = 'accepted';
const DOMAIN: number = 0x0A11;

function open(context: common.Context): preferences.Preferences {
  return preferences.getPreferencesSync(context, { name: STORE });
}

/**
 * 是否已同意。读不到时按「未同意」处理 —— 宁可多弹一次，也不能漏掉合规拦截。
 */
export function privacyAccepted(context: common.Context): boolean {
  try {
    return open(context).getSync(KEY, false) === true;
  } catch (error) {
    const failure = error as BusinessError;
    hilog.warn(DOMAIN, 'MonkeyAI', '%{public}s', `[privacy] 读取同意状态失败，按未同意处理：${failure.code} ${failure.message}`);
    return false;
  }
}

/** 记住同意；写失败只记日志，本次会话仍然放行（用户已经点过了） */
export function acceptPrivacy(context: common.Context): void {
  try {
    const store = open(context);
    store.putSync(KEY, true);
    store.flushSync();
    hilog.warn(DOMAIN, 'MonkeyAI', '%{public}s', '[privacy] 用户已同意');
  } catch (error) {
    const failure = error as BusinessError;
    hilog.warn(DOMAIN, 'MonkeyAI', '%{public}s', `[privacy] 写入同意状态失败：${failure.code} ${failure.message}`);
  }
}
