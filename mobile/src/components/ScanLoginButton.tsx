/** Shared QR entry for onboarding and accounts. The address-login gesture stays private; `autoScan` lets the pairing failure path reopen the camera on return. */
import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Platform,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { openSheet } from '../store/sheets';
import { SheetContent } from './SheetContent';
import { HapticPressable } from '../ui/HapticPressable';
import { Icon } from '../ui/Icon';
import {
  parsePairPayload,
  isAppDownloadQr,
  type PairPayload,
} from '../lib/qr-payload';
import {
  qrFailureCode,
  QR_CAMERA_DENIED,
  QR_NOT_FOUND,
  QR_SCAN_FAILED,
  scanQr,
} from '../native/qr-scanner';
import { SettingsButton } from '../ui/settings/controls';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';
import { t } from '../i18n';

function GuideStep({
  number,
  title,
  last,
  children,
}: {
  number: number;
  title: string;
  last: boolean;
  children?: React.ReactNode;
}) {
  const styles = useStyles(makeStyles);
  return (
    <View style={styles.step}>
      <View style={styles.rail}>
        <View style={styles.badge}>
          <Text style={styles.number}>{number}</Text>
        </View>
        {!last && <View style={styles.connector} />}
      </View>
      <View style={[styles.stepBody, !last && styles.betweenSteps]}>
        <Text style={styles.instruction}>{title}</Text>
        {children}
      </View>
    </View>
  );
}

export function ScanLoginButton({
  onPairing,
  onManualLogin,
  onRescan,
  autoScan,
  disabled = false,
  testID,
}: {
  onPairing?(payload: PairPayload): void;
  onManualLogin?(): void;
  /**
   * Android 弹层关闭会把当前页整页重建（见 NativePagePackage 的 reset），
   * 旧实例里的 scan() 结果没有页面接收，表现成「点了开始扫码什么都不发生」。
   * 提供这个回调时，改为让 App 在当前路由上递增 autoScan，
   * 由重建后的页面自己拉起相机。
   */
  onRescan?(): void;
  /**
   * 递增标记：变了就自动拉起扫码，用于配对失败后「重新扫码」回到这一页。
   * 只认新值，同一标记重复渲染不会再次弹相机。
   */
  autoScan?: number;
  disabled?: boolean;
  testID: string;
}) {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(true);
  const inFlight = useRef(false);
  const manualSelected = useRef(false);
  const handledScan = useRef<number | undefined>(undefined);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const scan = async () => {
    if (disabled || inFlight.current || manualSelected.current) return;
    inFlight.current = true;
    setScanning(true);
    setError('');
    try {
      const value = await scanQr();
      if (!mounted.current || value === null) return;
      const payload = parsePairPayload(value);
      if (!payload) {
        /*
          扫到官网下载码时不能只说「请扫描登录二维码」：那一个码就在同一个
          弹窗里、位置更显眼，用户很可能就是先扫了它。提示要指明下一步——
          在电脑上点「我已安装好 APP」，再扫第二步的码。
        */
        setError(
          t(isAppDownloadQr(value) ? 'c2.appDownloadQr' : 'c2.scanHint'),
        );
        return;
      }
      onPairing?.(payload);
    } catch (reason) {
      if (!mounted.current) return;
      const code = qrFailureCode(reason);
      if (code === QR_CAMERA_DENIED) {
        setError(t('c2.cameraDenied'));
      } else if (code === QR_NOT_FOUND) {
        setError(t('c2.noQrFound'));
      } else if (code === QR_SCAN_FAILED) {
        setError(t('c2.scanAgain'));
      } else {
        setError(t('c2.noScanner'));
      }
    } finally {
      inFlight.current = false;
      if (mounted.current) setScanning(false);
    }
  };

  useEffect(() => {
    if (!autoScan || handledScan.current === autoScan) return;
    handledScan.current = autoScan;
    scan().catch(() => undefined);
    // scan 每次渲染都是新函数，这里只按标记变化触发。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoScan]);

  return (
    <View style={styles.entry}>
      <SettingsButton
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={t('c2.scanLogin')}
        accessibilityState={{ disabled: disabled || scanning, busy: scanning }}
        disabled={disabled || scanning}
        delayLongPress={10_000}
        onPressIn={() => {
          manualSelected.current = false;
        }}
        onLongPress={!onManualLogin ? undefined : () => {
          if (disabled || inFlight.current) return;
          manualSelected.current = true;
          setError('');
          onManualLogin();
        }}
        onPress={() => {
          if (!disabled && !manualSelected.current && !inFlight.current)
            openSheet({
              kind: 'scan-guide',
              onStart: () => {
                /*
                  Android 的弹层关闭会整页重建（原生 reset），这个闭包属于
                  即将销毁的旧实例：直接 scan() 拿到权限与二维码也没有页面接收。
                  交给 App 递增 autoScan，让重建后的页面自己拉起扫码。
                */
                if (Platform.OS === 'android' && onRescan) {
                  onRescan();
                  return;
                }
                if (mounted.current) scan().catch(() => undefined);
              },
            });
        }}
        style={styles.button}
      >
        {scanning ? (
          <ActivityIndicator
            size="small"
            color={theme.color.primaryForeground}
          />
        ) : (
          <Icon
            name="scan-qr-code"
            size={20}
            color={theme.color.primaryForeground}
          />
        )}
        <SettingsButton.Label style={styles.buttonText}>
          {scanning ? t('c2.openingCamera') : t('c2.scanLogin')}
        </SettingsButton.Label>
      </SettingsButton>
      {error ? (
        <Text
          testID={`${testID}-error`}
          accessibilityRole="alert"
          style={styles.error}
        >
          {error}
        </Text>
      ) : null}
    </View>
  );
}

export function ScanGuideSheet({
  onStart,
  onClose,
}: {
  onStart(): void;
  onClose(): void;
}) {
  const styles = useStyles(makeStyles);
  const { width, height, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const pending = useRef<null | (() => void)>(null);
  // 先等引导内容卸载；iOS 扫码模块会继续等 UIKit 的弹层退场完成。
  useEffect(
    () => () => {
      const start = pending.current;
      pending.current = null;
      if (start) requestAnimationFrame(start);
    },
    [],
  );
  const available = Math.max(
    0,
    height - insets.top - insets.bottom - 80 - 180 * fontScale,
  );
  const shots = [
    require('../assets/scan-guide/connect.png'),
    require('../assets/scan-guide/installed.png'),
  ];
  const ratios = [302 / 81, 661 / 301];
  return (
    <SheetContent
      title={t('c2.scanLogin')}
      description=""
      bodyInset="header"
      testID="scan-guide"
      closeTestID="scan-guide-close"
      onClose={onClose}
    >
      <View style={styles.spacer} />
      {(['guideDesktop', 'guideConnect', 'guideInstalled', 'guideScanCode'] as const).map(
        (label, i) => (
          <GuideStep
            key={label}
            number={i + 1}
            last={i === 3}
            title={t(('c2.' + label) as `c2.${typeof label}`)}
          >
            {(i === 1 || i === 2 ? [i - 1] : []).map(k => {
              const w = Math.max(
                0,
                Math.min(
                  width - 76,
                  k === 0 ? 200 : 340,
                  (available / 3) * ratios[k],
                ),
              );
              const shotStyle = { width: w, height: w / ratios[k] };
              return w > 0 ? (
                <Image
                  key={k}
                  accessible={false}
                  source={shots[k]}
                  resizeMode="contain"
                  style={[styles.shot, shotStyle]}
                />
              ) : null;
            })}
          </GuideStep>
        ),
      )}
      <HapticPressable
        testID="scan-guide-start"
        accessibilityRole="button"
        style={styles.start}
        onPress={() => {
          if (!pending.current) {
            pending.current = onStart;
            onClose();
          }
        }}
      >
        <Text style={styles.buttonText}>{t('c2.startScan')}</Text>
      </HapticPressable>
    </SheetContent>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    entry: { gap: theme.space.sm },
    spacer: { height: theme.space.gap },
    shot: { borderRadius: theme.radius.sm },
    step: { flexDirection: 'row', gap: 12 },
    rail: { width: 24, alignItems: 'center' },
    badge: {
      width: 24,
      height: 24,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.color.primary,
    },
    connector: { flex: 1, width: 1, backgroundColor: theme.color.borderStrong },
    stepBody: { flex: 1, minWidth: 0, gap: 6, paddingBottom: 12 },
    betweenSteps: { paddingBottom: 20 },
    number: {
      textAlign: 'center',
      ...theme.typography.label,
      color: theme.color.primaryForeground,
    },
    instruction: {
      minHeight: 24,
      ...theme.typography.body,
      color: theme.color.text,
    },

    start: {
      marginTop: 6,
      minHeight: 46,
      borderRadius: theme.radius.lg,
      backgroundColor: theme.color.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    button: {
      minHeight: 52,
      borderRadius: theme.radius.lg,
      backgroundColor: theme.color.primary,
      flexDirection: 'row',
      gap: theme.space.sm,
    },
    buttonText: {
      ...theme.typography.label,
      color: theme.color.primaryForeground,
    },
    error: { ...theme.typography.description, color: theme.color.danger },
  });
