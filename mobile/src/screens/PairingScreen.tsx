/** QR pairing: join with PKCE, wait for desktop confirmation, then store the session. */
import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  joinPairing,
  pollPairingToken,
  type JoinedPairing,
} from '../api/pairing';
import { auth } from '../auth/session';
import { describeMobileClient } from '../lib/client-info';
import { loadOrCreateMachineId } from '../lib/endpoint-id';
import { createPkce } from '../lib/oauth-url';
import type { PairPayload } from '../lib/qr-payload';
import type { AuthService } from '../services';
import type { AuthSession } from '../types';
import { SettingsButton, SettingsCard } from '../ui/settings/controls';
import { SettingsPage } from '../ui/settings/SettingsPage';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';

type Phase = 'joining' | 'waiting' | 'finishing' | 'error';
const EXPIRED = '配对已过期，请回到电脑上重新生成二维码。';

export function PairingScreen({
  payload,
  onSignedIn,
  onCancel,
  active = true,
  service = auth,
}: {
  payload: PairPayload;
  onSignedIn(session: AuthSession): void;
  onCancel(): void;
  active?: boolean;
  service?: AuthService;
}) {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const [phase, setPhase] = useState<Phase>('joining');
  const [joined, setJoined] = useState<JoinedPairing | null>(null);
  const [left, setLeft] = useState(0);
  const [message, setMessage] = useState('');
  const callbacks = useRef({ onSignedIn, onCancel });
  callbacks.current = { onSignedIn, onCancel };
  const cancelRun = useRef<() => void>(() => undefined);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let terminal = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tick: ReturnType<typeof setInterval> | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    let expiresAt = 0;
    let delay = 5000;
    const clear = () => {
      clearTimeout(timer);
      clearInterval(tick);
      clearTimeout(timeout);
    };
    const fail = (text: string) => {
      if (cancelled || terminal) return;
      terminal = true;
      clear();
      controller.abort();
      setPhase('error');
      setMessage(text);
    };
    cancelRun.current = () => {
      cancelled = true;
      clear();
      controller.abort();
    };
    setPhase('joining');
    setJoined(null);
    setMessage('');
    const pkce = createPkce();
    const run = async () => {
      try {
        const machineId = await loadOrCreateMachineId();
        if (cancelled || terminal) return;
        const client = describeMobileClient();
        if (!client) {
          fail('当前设备暂时无法配对。');
          return;
        }
        const result = await joinPairing({
          serverUrl: payload.serverUrl,
          pairingId: payload.pairingId,
          secret: payload.secret,
          challenge: pkce.challenge,
          signal: controller.signal,
          device: {
            machineId,
            displayName: client.device_name,
            platform: client.platform,
            osVersion: client.os_version,
            arch: client.arch,
          },
        });
        if (cancelled || terminal) return;
        setJoined(result);
        setPhase('waiting');
        delay = Math.max(result.interval, 2) * 1000;
        expiresAt = Date.now() + result.expiresIn * 1000;
        const updateLeft = () => {
          if (Date.now() >= expiresAt) {
            fail(EXPIRED);
            return;
          }
          setLeft(Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)));
        };
        updateLeft();
        tick = setInterval(updateLeft, 1000);
        const poll = async (): Promise<void> => {
          if (cancelled || terminal) return;
          if (Date.now() >= expiresAt) {
            fail(EXPIRED);
            return;
          }
          try {
            const outcome = await pollPairingToken({
              serverUrl: payload.serverUrl,
              deviceCode: result.deviceCode,
              verifier: pkce.verifier,
              signal: controller.signal,
            });
            if (cancelled || terminal) return;
            switch (outcome.kind) {
              case 'token': {
                clear();
                setPhase('finishing');
                if (!service.completePairingLogin) {
                  fail('当前版本暂时无法完成登录。');
                  return;
                }
                const session = await service.completePairingLogin({
                  serverUrl: payload.serverUrl,
                  ...outcome.token,
                  signal: controller.signal,
                });
                if (cancelled || terminal) return;
                terminal = true;
                callbacks.current.onSignedIn(session);
                return;
              }
              case 'slow_down':
                delay += 5000;
                break;
              case 'pending':
                break;
              case 'denied':
                fail('电脑端已拒绝这次配对，请重新扫码。');
                return;
              case 'expired':
                fail(EXPIRED);
                return;
              default:
                fail('配对失败，请检查网络后重新扫码。');
                return;
            }
            timer = setTimeout(() => {
              poll().catch(() => fail('连接中断，请重新扫码。'));
            }, delay);
          } catch {
            fail('登录失败，请检查网络与系统密钥库后重新扫码。');
          }
        };
        timer = setTimeout(() => {
          poll().catch(() => fail('连接中断，请重新扫码。'));
        }, delay);
      } catch (error) {
        const code = (error as { code?: string })?.code;
        fail(
          code === 'pairing_not_found'
            ? '二维码已失效，请回到电脑上重新生成。'
            : code === 'pairing_already_joined'
            ? '这台电脑正在配对其他手机，请重新生成二维码。'
            : '连接服务器失败，请检查网络后重新扫码。',
        );
      }
    };
    timeout = setTimeout(
      () => fail('配对超时，请回到电脑上重新生成二维码。'),
      3 * 60 * 1000,
    );
    const subscription = AppState.addEventListener('change', next => {
      if (next === 'active' && expiresAt > 0 && Date.now() >= expiresAt)
        fail(EXPIRED);
    });
    run().catch(() => fail('配对失败，请重新扫码。'));
    return () => {
      cancelRun.current();
      subscription.remove();
    };
  }, [active, payload.serverUrl, payload.pairingId, payload.secret, service]);

  const cancel = () => {
    cancelRun.current();
    callbacks.current.onCancel();
  };
  return (
    <SettingsPage
      title="扫码登录"
      onBack={cancel}
      backTestID="pairing-back"
      description="请在电脑端确认配对，完成后将自动登录。"
      footer={
        <SettingsButton
          variant="secondary"
          onPress={cancel}
          testID="pairing-cancel"
        >
          <SettingsButton.Label>
            {phase === 'error' ? '重新扫码' : '取消配对'}
          </SettingsButton.Label>
        </SettingsButton>
      }
    >
      <SettingsCard style={styles.card}>
        <SettingsCard.Body style={styles.body}>
          <SettingsCard.Title style={styles.cardTitle}>
            {phase === 'error' ? '未能完成登录' : '确认配对码'}
          </SettingsCard.Title>
          {phase === 'waiting' && joined ? (
            <>
              <Text style={styles.code} testID="pairing-code" selectable>
                {joined.userCode}
              </Text>
              <SettingsCard.Description>
                在电脑上输入这串码，{left} 秒内有效
              </SettingsCard.Description>
            </>
          ) : phase === 'error' ? (
            <Text style={styles.error} accessibilityRole="alert">
              {message}
            </Text>
          ) : (
            <View style={styles.row}>
              <ActivityIndicator size="small" color={theme.color.primary} />
              <Text style={styles.muted}>
                {phase === 'finishing' ? '正在完成登录…' : '正在加入配对…'}
              </Text>
            </View>
          )}
        </SettingsCard.Body>
      </SettingsCard>
      <Text style={styles.server} numberOfLines={2}>
        {payload.serverUrl}
      </Text>
    </SettingsPage>
  );
}
const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    card: { marginHorizontal: theme.gutter, marginTop: theme.space.lg },
    body: {
      alignItems: 'center',
      gap: theme.space.md,
      padding: theme.space.lg,
    },
    cardTitle: { textAlign: 'center' },
    code: {
      ...theme.typography.pairingCode,
      color: theme.color.text,
      textAlign: 'center',
    },
    row: { flexDirection: 'row', gap: theme.space.sm, alignItems: 'center' },
    muted: { ...theme.typography.description, color: theme.color.textMuted },
    error: {
      ...theme.typography.body,
      color: theme.color.danger,
      textAlign: 'center',
    },
    server: {
      ...theme.typography.caption,
      color: theme.color.textFaint,
      textAlign: 'center',
      margin: theme.space.md,
    },
  });
