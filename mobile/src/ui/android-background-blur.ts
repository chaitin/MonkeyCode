/** 同名原生视图只能注册一次；页头和 dock 必须复用这一份 Host。 */
import { createElement } from 'react';
import { Platform, View, requireNativeComponent, type ViewProps } from 'react-native';
import { useUI } from '../store/ui';

const NativeBlur =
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

function ConfigurableBlur(props: React.ComponentProps<NonNullable<typeof NativeBlur>>) {
  const { chatDebug, motionReduced } = useUI();
  if (motionReduced || chatDebug?.disableAndroidBlur || !NativeBlur) {
    return createElement(View, { style: props.style, pointerEvents: props.pointerEvents });
  }
  return createElement(NativeBlur, props);
}

export const AndroidBackgroundBlur = NativeBlur ? ConfigurableBlur : null;
