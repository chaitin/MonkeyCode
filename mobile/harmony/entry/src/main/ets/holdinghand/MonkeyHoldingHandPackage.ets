import { motion } from '@kit.MultimodalAwarenessKit';
import {
  AnyThreadTurboModule, AnyThreadTurboModuleContext,
  AnyThreadTurboModuleFactory, RNOHPackage,
} from '@rnoh/react-native-openharmony';

/** 只提供握持手，不以折叠状态作为能力开关。 */
class MonkeyHoldingHandTurboModule extends AnyThreadTurboModule {
  private subscribed: boolean = false;
  private onHand = (status: motion.HoldingHandStatus): void => {
    this.ctx.rnInstance.emitDeviceEvent('MonkeyHoldingHandChanged', status);
  };

  start(): void {
    if (this.subscribed) return;
    try {
      motion.on('holdingHandChanged', this.onHand);
      this.subscribed = true;
    } catch (error) {
      // 801（设备不支持）、201（权限不可用）均降级为居中。
      this.ctx.rnInstance.emitDeviceEvent('MonkeyHoldingHandChanged', 16);
    }
  }

  stop(): void {
    if (!this.subscribed) return;
    try {
      motion.off('holdingHandChanged', this.onHand);
      this.subscribed = false;
    } catch (error) {
      // 保留订阅标记，下次停止时仍可重试。
    }
  }
}

class HoldingHandFactory extends AnyThreadTurboModuleFactory {
  createTurboModule(name: string): AnyThreadTurboModule | null {
    return name === 'MonkeyHoldingHand' ? new MonkeyHoldingHandTurboModule(this.ctx) : null;
  }
  hasTurboModule(name: string): boolean {
    return name === 'MonkeyHoldingHand';
  }
}

export default class MonkeyHoldingHandPackage extends RNOHPackage {
  override createAnyThreadTurboModuleFactory(ctx: AnyThreadTurboModuleContext): AnyThreadTurboModuleFactory {
    return new HoldingHandFactory(ctx);
  }
}
