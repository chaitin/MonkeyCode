/** System title menus on iOS/Android; native Alert actions on other platforms. */
import React from 'react';
import {
  Alert,
  Keyboard,
  Platform,
  UIManager,
  requireNativeComponent,
  type NativeSyntheticEvent,
  type ViewProps,
} from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';
import { DrawerPanBoundary } from './ConversationDrawer';

type Action = 'copy' | 'rename';
type ActionEvent = { action: Action; menuKey: string };
interface NativeProps extends ViewProps {
  menuKey: string;
  onAction(event: NativeSyntheticEvent<ActionEvent>): void;
}
const NativeMenu =
  (Platform.OS === 'ios' || Platform.OS === 'android') &&
  UIManager.hasViewManagerConfig('MonkeyTitleContextMenu')
    ? requireNativeComponent<NativeProps>('MonkeyTitleContextMenu')
    : null;

export function NativeTitleContextMenu({
  children,
  menuKey,
  title,
  onAction,
}: {
  children: React.ReactElement;
  menuKey: string;
  title: string;
  onAction(action: Action): void;
}) {
  const accessibility = {
    accessibilityRole: 'button' as const,
    accessibilityLabel: `对话标题，${title}`,
    accessibilityHint: '长按可复制或修改标题',
    accessibilityActions: [
      { name: 'copy', label: '复制标题' },
      { name: 'rename', label: '修改标题' },
    ],
    onAccessibilityAction: (
      event: NativeSyntheticEvent<{ actionName: string }>,
    ) => {
      const action = event.nativeEvent.actionName;
      if (action === 'copy' || action === 'rename') onAction(action);
    },
  };
  return (
    <DrawerPanBoundary>
      {NativeMenu ? (
        <NativeMenu
          {...accessibility}
          testID="chat-title-menu"
          menuKey={menuKey}
          // Fabric's iOS legacy wrapper returns nil when BoxOnly hits itself.
          // Auto allows touches to reach the UIKit view and its recognizer.
          pointerEvents={Platform.OS === 'ios' ? 'auto' : 'box-only'}
          collapsable={false}
          onTouchStart={event => event.stopPropagation()}
          onAction={event => {
            if (event.nativeEvent.menuKey === menuKey)
              onAction(event.nativeEvent.action);
          }}
        >
          {children}
        </NativeMenu>
      ) : (
        <HapticPressable
          {...accessibility}
          testID="chat-title-menu"
          onTouchStart={event => event.stopPropagation()}
          onPress={Keyboard.dismiss}
          onLongPress={() =>
            Alert.alert('对话标题', undefined, [
              { text: '复制标题', onPress: () => onAction('copy') },
              { text: '修改标题', onPress: () => onAction('rename') },
              { text: '取消', style: 'cancel' },
            ])
          }
        >
          {children}
        </HapticPressable>
      )}
    </DrawerPanBoundary>
  );
}
