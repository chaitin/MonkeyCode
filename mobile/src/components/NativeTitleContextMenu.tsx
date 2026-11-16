/**
 * [INPUT]: 依赖 RN 的 Modal / Platform / UIManager 与主题 token。
 * [OUTPUT]: 长按对话标题弹出「复制 / 修改」菜单：iOS / 安卓走原生 recognizer，
 *           鸿蒙及原生模块缺失的平台上用 JS 浮动 toolbar 兜底。
 * [POS]: 标题的上下文菜单入口；菜单内容只表达两个动作，真正的改名对话框在 TaskTitleMenu。
 * [PROTOCOL]: 鸿蒙没有 MonkeyTitleContextMenu 这个原生模块，以前的兜底是 Alert.alert——
 *             那是系统对话框，和另外两端的文字 toolbar 完全不是一回事（T15）。
 *             现在兜底统一走下面的 JS toolbar；只有连浮层都不可用时才退到 Alert。
 */
import React, { useContext, useState } from 'react';
import {
  Keyboard,
  Modal,
  Platform,
  StyleSheet,
  Text,
  UIManager,
  View,
  requireNativeComponent,
  useWindowDimensions,
  type NativeSyntheticEvent,
  type ViewProps,
} from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { DrawerPanBoundary } from './ConversationDrawer';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { t } from '../i18n';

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
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  /*
    直接读 Context 而不是 useSafeAreaInsets：后者在没有 Provider 时（大量
    只挂单个组件的测试）会抛错，把整棵树打死。这里缺省 0 就够了——
    toolbar 本来就会在真实应用里跟着状态栏下移。
  */
  const insets = useContext(SafeAreaInsetsContext) ?? {
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  };
  const { width } = useWindowDimensions();
  const [toolbar, setToolbar] = useState(false);

  const accessibility = {
    accessibilityRole: 'button' as const,
    accessibilityLabel: t('c7.titleA11y', { title }),
    accessibilityHint: t('c2.longPressHint'),
    accessibilityActions: [
      { name: 'copy', label: t('c2.copyTitle') },
      { name: 'rename', label: t('c2.editTitle') },
    ],
    onAccessibilityAction: (
      event: NativeSyntheticEvent<{ actionName: string }>,
    ) => {
      const action = event.nativeEvent.actionName;
      if (action === 'copy' || action === 'rename') onAction(action);
    },
  };

  const choose = (action: Action) => {
    setToolbar(false);
    onAction(action);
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
        <>
          <HapticPressable
            {...accessibility}
            testID="chat-title-menu"
            onTouchStart={event => event.stopPropagation()}
            onPress={Keyboard.dismiss}
            onLongPress={() => setToolbar(true)}
          >
            {children}
          </HapticPressable>
          <Modal
            transparent
            visible={toolbar}
            animationType="fade"
            statusBarTranslucent
            onRequestClose={() => setToolbar(false)}
          >
            {/*
              遮罩与 toolbar 是同级节点：套在一起会让遮罩接管 toolbar 内的触摸，
              菜单项就点不动了（与 HeaderMenu 同一个坑）。
            */}
            <View style={styles.root}>
              <HapticPressable
                testID="chat-title-toolbar-backdrop"
                accessibilityLabel={t('vx.closeTitleMenu')}
                onPress={() => setToolbar(false)}
                style={styles.backdrop}
              />
              <View
                testID="chat-title-toolbar"
                style={[
                  styles.toolbar,
                  {
                    top: insets.top + 8,
                    left: Math.max(12, (width - TOOLBAR_WIDTH) / 2),
                    borderColor: theme.color.border,
                  },
                ]}
                accessibilityViewIsModal
                onTouchStart={event => event.stopPropagation()}
              >
                <HapticPressable
                  testID="chat-title-toolbar-copy"
                  accessibilityRole="button"
                  accessibilityLabel={t('c3.copyTitle')}
                  onPress={() => choose('copy')}
                  style={({ pressed }) => [
                    styles.action,
                    pressed && styles.actionPressed,
                  ]}
                >
                  <Text style={styles.actionText}>{t('c3.copy')}</Text>
                </HapticPressable>
                <View style={styles.divider} />
                <HapticPressable
                  testID="chat-title-toolbar-rename"
                  accessibilityRole="button"
                  accessibilityLabel={t('c3.editTitle')}
                  onPress={() => choose('rename')}
                  style={({ pressed }) => [
                    styles.action,
                    pressed && styles.actionPressed,
                  ]}
                >
                  <Text style={styles.actionText}>{t('c3.editTitle')}</Text>
                </HapticPressable>
              </View>
            </View>
          </Modal>
        </>
      )}
    </DrawerPanBoundary>
  );
}

/** toolbar 的固定宽度：两个动作（复制 / 修改标题）够用，再宽就显得像对话框。 */
const TOOLBAR_WIDTH = 196;

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    root: { flex: 1 },
    backdrop: { ...StyleSheet.absoluteFillObject },
    /*
      深色小圆角条：与系统文字 toolbar 的观感一致，压在页面最上层。
      不引阴影——深色底在浅色页面上已经足够分开。
    */
    toolbar: {
      position: 'absolute',
      width: TOOLBAR_WIDTH,
      height: 44,
      flexDirection: 'row',
      alignItems: 'center',
      borderRadius: theme.radius.md,
      borderWidth: theme.hairline,
      backgroundColor: 'rgba(23,23,23,0.96)',
    },
    action: { flex: 1, height: '100%', alignItems: 'center', justifyContent: 'center' },
    actionPressed: { backgroundColor: 'rgba(255,255,255,0.12)' },
    actionText: { ...theme.typography.label, color: theme.color.onDark },
    divider: { width: theme.hairline, height: 22, backgroundColor: 'rgba(255,255,255,0.2)' },
  });

export default NativeTitleContextMenu;
