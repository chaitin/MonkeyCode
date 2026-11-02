import { Platform, TurboModuleRegistry, type TurboModule } from 'react-native';

export interface HarmonyNativeNavigation extends TurboModule {
  navigate(request: string): Promise<void>;
  isPageReady(key: string): Promise<boolean>;
}

export const harmonyNativeNavigation = (Platform.OS as string) === 'harmony'
  ? TurboModuleRegistry.get<HarmonyNativeNavigation>('MonkeyNativeNavigation')
  : null;
