/**
 * 关键资产（keychain）存储：鸿蒙侧的 react-native-keychain 等价实现。
 *
 * [INPUT]: 依赖 AssetStoreKit（@kit.AssetStoreKit）与 RNOH 的 TurboModule 基类。
 * [OUTPUT]: TurboModule `MonkeyKeychain`：hasGenericPassword / setGenericPassword /
 *           getGenericPassword / resetGenericPassword 四个方法，形状与
 *           react-native-keychain 一致，JS 侧可以直接替换。
 * [POS]: 鸿蒙端凭据存储的唯一出口。之前没有这个模块时 Platform.OS === 'harmony'
 *        被当成「无密钥库」，登录直接抛 secure_store_unavailable。
 * [PROTOCOL]:
 *   1. ASSET 以「别名」为唯一索引，别名只能用 Uint8Array；service 名直接当别名。
 *   2. 明文上限 1024 字节（SECRET）。登录态里有 access/refresh token，实测在
 *      800 字节上下，接近上限但不超；超了会抛 NOT_SUPPORT，JS 侧会明确报错而不是静默丢数据。
 *   3. 访问控制用 DEVICE_FIRST_UNLOCKED：开机后首次解锁即可读，冷启动恢复登录
 *      不需要用户当场解锁（要求「解锁状态才可访问」会让自动登录经常失败）。
 *   4. 错误码 24000002（NOT_FOUND）在 read/remove 里当成「没有这条」而不是异常。
 *   5. ArkTS 的限制：不能用对象字面量当类型（arkts-no-obj-literals-as-types）、
 *      不能 throw 任意值（arkts-limited-throw）。返回类型一律显式声明 interface，
 *      throw 一律包成 Error。
 */

import { asset } from '@kit.AssetStoreKit';
import { util } from '@kit.ArkTS';
import { BusinessError } from '@kit.BasicServicesKit';
import { AnyThreadTurboModule, AnyThreadTurboModuleContext } from '@rnoh/react-native-openharmony/ts';

/** ASSET 的 NOT_FOUND：查不到/删不到都回它，业务上等价于「没有」。 */
const NOT_FOUND = 24000002;

function toBytes(value: string): Uint8Array {
  return new util.TextEncoder().encodeInto(value);
}

function fromBytes(value: Uint8Array): string {
  return util.TextDecoder.create('utf-8').decodeToString(value);
}

/** 一次「写入成功」的返回值；与 react-native-keychain 的 storage 字段对齐。 */
export interface StoredResult {
  service: string;
  storage: string;
}

/** 读回的一条记录。 */
export interface StoredEntry {
  username: string;
  password: string;
  service: string;
}

export class MonkeyKeychainTurboModule extends AnyThreadTurboModule {
  /** TurboModule 名；Package 注册与 JS 侧取值都用它，避免两处写死字符串。 */
  static readonly NAME = 'MonkeyKeychain';

  constructor(ctx: AnyThreadTurboModuleContext) {
    super(ctx);
  }

  /**
   * 查一列：有就返回 { alias, secret }，没有返回 null。
   *
   * RETURN_TYPE = ALL 表示连明文一起取（取明文要解密，单条查询即可，不必批量）。
   */
  private async read(alias: string): Promise<StoredEntry | null> {
    const query: asset.AssetMap = new Map();
    query.set(asset.Tag.ALIAS, toBytes(alias));
    query.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL);
    try {
      const rows = await asset.query(query);
      if (!rows || rows.length === 0) return null;
      const first = rows[0];
      const secret = first.get(asset.Tag.SECRET) as Uint8Array | undefined;
      if (!secret) return null;
      const username = first.get(asset.Tag.DATA_LABEL_CRITICAL_1) as Uint8Array | undefined;
      const entry: StoredEntry = {
        username: username ? fromBytes(username) : '',
        password: fromBytes(secret),
        service: alias,
      };
      return entry;
    } catch (error) {
      const err = error as BusinessError;
      if (err.code === NOT_FOUND) return null;
      throw new Error(`asset_query_failed: ${err.code} ${err.message}`);
    }
  }

  /** 这条别名下是否已有资产。react-native-keychain 的 hasGenericPassword。 */
  async hasGenericPassword(service: string): Promise<boolean> {
    const found = await this.read(service);
    return found !== null;
  }

  /**
   * 写入（存在则覆盖）。
   *
   * ASSET.add 遇到同名别名默认抛 CONFLICT，所以先 remove 再 add：
   * 覆盖语义与 react-native-keychain 的 setGenericPassword 一致。
   */
  async setGenericPassword(
    username: string,
    password: string,
    service: string,
  ): Promise<StoredResult> {
    await this.removeQuietly(service);

    const attrs: asset.AssetMap = new Map();
    attrs.set(asset.Tag.ALIAS, toBytes(service));
    attrs.set(asset.Tag.SECRET, toBytes(password));
    // 首次解锁后可访问：冷启动恢复登录不需要用户当场解锁
    attrs.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_FIRST_UNLOCKED);
    // username 用有完整性保护的附属信息存，读的时候一起带回来
    attrs.set(asset.Tag.DATA_LABEL_CRITICAL_1, toBytes(username));
    try {
      await asset.add(attrs);
    } catch (error) {
      const err = error as BusinessError;
      throw new Error(`asset_add_failed: ${err.code} ${err.message}`);
    }
    const result: StoredResult = { service, storage: 'asset-store' };
    return result;
  }

  /** 读回一条：{ username, password, service }；没有返回 false。 */
  async getGenericPassword(service: string): Promise<StoredEntry | false> {
    const found = await this.read(service);
    if (!found) return false;
    return found;
  }

  /** 删一条；不存在也算成功（幂等），返回是否真的删掉了。 */
  async resetGenericPassword(service: string): Promise<boolean> {
    const existed = (await this.read(service)) !== null;
    await this.removeQuietly(service);
    return existed;
  }

  private async removeQuietly(service: string): Promise<void> {
    const query: asset.AssetMap = new Map();
    query.set(asset.Tag.ALIAS, toBytes(service));
    try {
      await asset.remove(query);
    } catch (error) {
      const err = error as BusinessError;
      // 没有这条不是错误：覆盖写与删不存在的记录都走这里
      if (err.code === NOT_FOUND) return;
      throw new Error(`asset_remove_failed: ${err.code} ${err.message}`);
    }
  }
}
