/**
 * Copyright (c) 2025 Huawei Technologies Co., Ltd.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * Importing some ets files in the following way results in runtime errors e.g.
 * import { setupRNOHWorker } from "@rnoh/react-native-openharmony"
 *
 * It looks like this is ArkTS problem and it may be fixed in the future.
 * For the time being, use direct imports.
 */
import { setupRNOHWorker } from '@rnoh/react-native-openharmony/src/main/ets/setupRNOHWorker';
import type { common } from '@kit.AbilityKit';
import { getRNOHPackages } from '../PackageProvider';
import { caPathProvider } from '../tls/PinnedTls';

/*
  TLS 信任策略必须在 worker 里定义：RNOH 不把 caPathProvider 序列化进 worker
  （CreateRNInstanceWorkerEnvPayload 里没有这个字段），主线程给的函数到不了这里。
  所以用 worker 侧拿到的 uiAbilityContext 现造一个。

  两个入口都挂同一份结论：
  - caPathProvider       → HTTP（Networking TurboModule 的每个请求）
  - webSocketOptions.caPathProvider → WebSocket（见 scripts/patch-rnoh-websocket.mjs）
  空串表示用系统根，非空表示**只用**这份 CA。
*/
setupRNOHWorker({
  createWorkerRNInstanceConfig: (_rnInstanceName, uiAbilityContext?: common.UIAbilityContext) => {
    const provider =
      uiAbilityContext === undefined ? undefined : caPathProvider(uiAbilityContext);
    return {
      thirdPartyPackagesFactory: getRNOHPackages,
      caPathProvider: provider,
      webSocketOptions: { caPathProvider: provider },
    };
  },
});
