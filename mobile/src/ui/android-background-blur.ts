/** 同名原生视图只能注册一次；页头和 dock 必须复用这一份 Host。 */
import { Platform, requireNativeComponent, type ViewProps } from 'react-native';

export const AndroidBackgroundBlur =
  Platform.OS === 'android'
    ? requireNativeComponent<
        ViewProps & {
          fade?: boolean;
          blurRadius?: number;
          sourceNativeID?: string;
          fadeHeight?: number;
          fadeFromTop?: boolean;
        }
      >('MonkeyHeaderBlur')
    : null;
