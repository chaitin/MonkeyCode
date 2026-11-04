/** Shared QR entry for onboarding and accounts. The address-login gesture stays private. */
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { parsePairPayload, type PairPayload } from '../lib/qr-payload';
import { qrFailureCode, QR_CAMERA_DENIED, scanQr } from '../native/qr-scanner';
import { SettingsButton } from '../ui/settings/controls';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';

export function ScanLoginButton({
  onPairing,
  onManualLogin,
  disabled = false,
  testID,
}: {
  onPairing?(payload: PairPayload): void;
  onManualLogin(): void;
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
        setError('请扫描电脑上的 MonkeyAI 登录二维码。');
        return;
      }
      onPairing?.(payload);
    } catch (reason) {
      if (!mounted.current) return;
      setError(
        qrFailureCode(reason) === QR_CAMERA_DENIED
          ? '请在系统设置中允许访问相机，或使用系统相机扫描登录二维码。'
          : '暂时无法打开相机，请重试或使用系统相机扫描登录二维码。',
      );
    } finally {
      inFlight.current = false;
      if (mounted.current) setScanning(false);
    }
  };

  return (
    <View style={styles.entry}>
      <SettingsButton
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel="扫码登录"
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
          <Svg width={20} height={20} viewBox="0 0 24 24" accessible={false}>
            <Path
              d="M8 3H4a1 1 0 0 0-1 1v4m13-5h4a1 1 0 0 1 1 1v4M3 16v4a1 1 0 0 0 1 1h4m8 0h4a1 1 0 0 0 1-1v-4M3 12h18"
              fill="none"
              stroke={theme.color.primaryForeground}
              strokeWidth={1.8}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </Svg>
        )}
        <SettingsButton.Label style={styles.buttonText}>
          {scanning ? '正在打开相机…' : '扫码登录'}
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
