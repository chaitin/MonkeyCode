import { RNOHPackage, UITurboModule, UITurboModuleFactory, UITurboModuleContext } from '@rnoh/react-native-openharmony';
import { NativeNavigationBridge, NativePageRequest } from './NativeNavigationBridge';

class NativeNavigationModule extends UITurboModule {
  async navigate(raw: string): Promise<void> {
    const request: NativePageRequest = JSON.parse(raw) as NativePageRequest;
    if (!request.key || !request.name || typeof request.route !== 'string') {
      throw new Error('invalid_native_navigation_request');
    }
    NativeNavigationBridge.navigate(request);
  }
  async isPageReady(key: string): Promise<boolean> {
    return NativeNavigationBridge.ready.has(key);
  }
}

class NavigationFactory extends UITurboModuleFactory {
  hasTurboModule(name: string): boolean { return name === 'MonkeyNativeNavigation'; }
  createTurboModule(name: string): UITurboModule | null {
    return this.hasTurboModule(name) ? new NativeNavigationModule(this.ctx) : null;
  }
}

export default class NativeNavigationPackage extends RNOHPackage {
  override createUITurboModuleFactory(ctx: UITurboModuleContext): UITurboModuleFactory {
    return new NavigationFactory(ctx);
  }
}
