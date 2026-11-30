// Copyright (c) 2024 Huawei Device Co., Ltd. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

/**
 * [INPUT]: 依赖主窗口的资源管理器、隐私同意记录和 web_engine 生命周期。
 * [OUTPUT]: 首次创建时提供同意状态，配置变化时更新首次启动页的文档语言。
 * [POS]: 鸿蒙桌面主窗口入口，在加载页面之前准备原生政策页所需状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import window from '@ohos.window';
import Want from '@ohos.app.ability.Want';
import AbilityConstant from '@ohos.app.ability.AbilityConstant';
import { Configuration } from '@ohos.app.ability.Configuration';

import { WebAbility } from 'web_engine';
import hilog from '@ohos.hilog';
import { privacyAccepted } from '../util/Privacy';

export default class EntryAbility extends WebAbility {
  onConfigurationUpdate(config: Configuration) {
    super.onConfigurationUpdate(config);
    this.updatePrivacyDocument();
  }

  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam) {
    // 必须在页面创建前写进 AppStorage：@StorageLink 的初值取自它，
    // 放到页面的 aboutToAppear 里再读，已同意的用户会先闪一下隐私页。
    this.updatePrivacyDocument();
    AppStorage.setOrCreate('privacyAccepted', privacyAccepted(this.context));
    super.onCreate(want, launchParam);
  }

  private updatePrivacyDocument(): void {
    try {
      const file = this.context.resourceManager.getStringSync($r('app.string.privacy_document').id);
      AppStorage.setOrCreate('privacyDocument', file);
    } catch {
      // 冷启动时组件使用随包英文正文，配置更新失败时继续显示已加载的语言。
      hilog.warn(0x0A11, 'MonkeyAI', '[privacy] 读取本地政策语言失败');
    }
  }

  async onDestroy(): Promise<void> {
    await super.onDestroy();
  }

  onWindowStageCreate(windowStage: window.WindowStage) {
    super.onWindowStageCreate(windowStage);
  }

  onWindowStageDestroy() {
    super.onWindowStageDestroy();
  }

  onForeground() {
    super.onForeground();
  }

  onBackground() {
    super.onBackground();
  }
  protected isAppEntry(): boolean {
    return true;
  }

};
