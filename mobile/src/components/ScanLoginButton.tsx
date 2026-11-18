/** Shared QR entry for onboarding and accounts. The address-login gesture stays private; `autoScan` lets the pairing failure path reopen the camera on return. */
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { Icon } from '../ui/Icon';
import { parsePairPayload, isAppDownloadQr, type PairPayload } from '../lib/qr-payload';
import { qrFailureCode, QR_CAMERA_DENIED, QR_NOT_FOUND, QR_SCAN_FAILED, scanQr } from '../native/qr-scanner';
import { SettingsButton } from '../ui/settings/controls';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';
import { t } from '../i18n';

export function ScanLoginButton({
  onPairing,
  onManualLogin,
  autoScan,
  disabled = false,
  testID,
}: {
  onPairing?(payload: PairPayload): void;
  onManualLogin(): void;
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
        setError(t(isAppDownloadQr(value) ? 'c2.appDownloadQr' : 'c2.scanHint'));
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
        onLongPress={() => {
          if (disabled || inFlight.current) return;
          manualSelected.current = true;
          setError('');
          onManualLogin();
        }}
        onPress={() => {
          scan().catch(() => undefined);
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

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    entry: { gap: theme.space.sm },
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
