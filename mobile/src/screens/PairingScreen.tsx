/** QR pairing: fetch the server's team name, show the destination and code, then await desktop confirmation. */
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
import { readBranding } from '../api/branding';
import { displayTeamName } from '../oem';
import { allowsLoginServer } from '../auth/login-server-policy';
import { setTrustedServerOrigin } from '../lib/tls-trust';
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
import { currentLocale, t } from '../i18n';

type Phase = 'joining' | 'waiting' | 'finishing' | 'error';
/** 过期提示要跟着语言走，所以是函数而不是模块常量。 */
const expiredText = () => t('pair.expired');

export function PairingScreen({
  payload,
  onSignedIn,
  onCancel,
  onRescan,
  active = true,
  service = auth,
}: {
  payload: PairPayload;
  onSignedIn(session: AuthSession): void;
  onCancel(): void;
  /**
   * 失败后的「重新扫码」：回到来时的页面并直接拉起扫码界面。
   * 配对链接来自二维码里的 secret，原地重试拿不到新的，必须重新扫一次。
   */
  onRescan?(): void;
  active?: boolean;
  service?: AuthService;
}) {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const [phase, setPhase] = useState<Phase>('joining');
  const [joined, setJoined] = useState<JoinedPairing | null>(null);
  const [left, setLeft] = useState(0);
  const [message, setMessage] = useState('');
  // 取配对码（join）阶段就失败时只有原因，不再顶一行「未能完成登录」。
  const [errorBeforeCode, setErrorBeforeCode] = useState(false);
  const [team, setTeam] = useState<{
    serverUrl: string;
    name: string;
  } | null>(null);
  const callbacks = useRef({ onSignedIn, onCancel, onRescan });
  callbacks.current = { onSignedIn, onCancel, onRescan };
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
    let gotCode = false;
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
      setErrorBeforeCode(!gotCode);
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
    setErrorBeforeCode(false);
    setTeam(null);
    // 扫码和系统相机深链最终都到这里；先判断，再登记 TLS 信任或发送配对凭据。
    if (!allowsLoginServer(payload.serverUrl)) {
      fail(t('pair.wrongServer'));
      return;
    }
    const pkce = createPkce();
    const run = async () => {
      try {
        /*
          先把二维码里的服务器登记为受信来源，**并且等它完成**，再发任何请求。

          这一步不能并行：setTrustedServerOrigin 要跨线程调原生模块，
          而 joinPairing 紧接着就发——抢在登记之前到达就会走系统默认校验，
          自签证书的服务器直接失败（这正是鸿蒙上 115 连不上的原因：
          日志里连 addOrigin 都没来得及打）。

          登记之后才读品牌名与提交配对，两者都在受信来源上。
        */
        await setTrustedServerOrigin(payload.serverUrl);
        if (cancelled || terminal) return;
        // 团队名来自二维码指向的服务器；登记已完成，这里只是显示用，失败不影响配对
        readBranding(payload.serverUrl)
          .then(branding => {
            if (cancelled || terminal) return;
            setTeam({ serverUrl: payload.serverUrl, name: displayTeamName(branding.workspaceName, currentLocale()) });
          })
          .catch(() => undefined);
        const machineId = await loadOrCreateMachineId();
        if (cancelled || terminal) return;
        const client = describeMobileClient();
        if (!client) {
          fail(t('pair.deviceUnavailable'));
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
        gotCode = true;
        setJoined(result);
        setPhase('waiting');
        delay = Math.max(result.interval, 2) * 1000;
        expiresAt = Date.now() + result.expiresIn * 1000;
        const updateLeft = () => {
          if (Date.now() >= expiresAt) {
            fail(expiredText());
            return;
          }
          setLeft(Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)));
        };
        updateLeft();
        tick = setInterval(updateLeft, 1000);
        const poll = async (): Promise<void> => {
          if (cancelled || terminal) return;
          if (Date.now() >= expiresAt) {
            fail(expiredText());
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
                  fail(t('pair.loginUnavailable'));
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
                fail(t('pair.rejected'));
                return;
              case 'expired':
                fail(expiredText());
                return;
              default:
                fail(t('pair.failed'));
                return;
            }
            timer = setTimeout(() => {
              poll().catch(() => fail(t('pair.disconnected')));
            }, delay);
          } catch {
            fail(t('pair.loginFailed'));
          }
        };
        timer = setTimeout(() => {
          poll().catch(() => fail(t('pair.disconnected')));
        }, delay);
      } catch (error) {
        const code = (error as { code?: string })?.code;
        fail(
          code === 'pairing_not_found'
            ? t('pair.qrExpired')
            : code === 'pairing_already_joined'
            ? t('pair.busy')
            : t('pair.serverFailed'),
        );
      }
    };
    timeout = setTimeout(
      () => fail(t('pair.timeout')),
      3 * 60 * 1000,
    );
    const subscription = AppState.addEventListener('change', next => {
      if (next === 'active' && expiresAt > 0 && Date.now() >= expiresAt)
        fail(expiredText());
    });
    run().catch(() => fail(t('pair.failedRetry')));
    return () => {
      cancelRun.current();
      subscription.remove();
    };
  }, [active, payload.serverUrl, payload.pairingId, payload.secret, service]);

  const cancel = () => {
    cancelRun.current();
    callbacks.current.onCancel();
  };
  const teamName = team?.serverUrl === payload.serverUrl ? team.name : '';
  return (
    <SettingsPage
      insetContent={false}
      title={t('pair.scanLogin')}
      onBack={cancel}
      backTestID="pairing-back"
      footer={
        <SettingsButton
          variant="secondary"
          onPress={() => {
            // 失败态没有可重试的对象：先停掉轮询，再回上一页拉起扫码。
            if (phase !== 'error') {
              cancel();
              return;
            }
            cancelRun.current();
            (callbacks.current.onRescan ?? callbacks.current.onCancel)();
          }}
          testID="pairing-cancel"
        >
          <SettingsButton.Label>
            {phase === 'error' ? t('pair.scanAgain') : t('pair.cancel')}
          </SettingsButton.Label>
        </SettingsButton>
      }
    >
      <View style={styles.intro}>
        <Text style={styles.lead}>
          {phase === 'error' ? t('pair.server') : t('pair.scanned')}
        </Text>
        <View style={styles.destination}>
          {teamName ? (
            <Text style={styles.teamName} testID="pairing-team-name">
              {teamName}
            </Text>
          ) : null}
          <Text style={styles.server} testID="pairing-server" selectable>
            {payload.serverUrl}
          </Text>
        </View>
        {phase !== 'error' && phase !== 'finishing' ? (
          <Text style={styles.instruction}>
            {t('vx.pairingCodeHint')}
          </Text>
        ) : null}
      </View>
      <SettingsCard style={styles.card}>
        <SettingsCard.Body style={styles.body}>
          {phase === 'waiting' && joined ? (
            <>
              <Text
                style={styles.code}
                testID="pairing-code"
                selectable
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.65}
              >
                {joined.userCode}
              </Text>
              <Text style={styles.expiry} testID="pairing-expiry">
                {t('vx.codeValidFor', { seconds: left })}
              </Text>
            </>
          ) : phase === 'error' ? (
            <>
              {errorBeforeCode ? null : (
                <SettingsCard.Title style={styles.cardTitle}>
                  {t('vx.loginNotCompleted')}
                </SettingsCard.Title>
              )}
              <Text style={styles.error} accessibilityRole="alert">
                {message}
              </Text>
            </>
          ) : (
            <View style={styles.row}>
              <ActivityIndicator size="small" color={theme.color.primary} />
              <Text style={styles.muted}>
                {phase === 'finishing' ? t('pair.completing') : t('pair.fetchingCode')}
              </Text>
            </View>
          )}
        </SettingsCard.Body>
      </SettingsCard>
    </SettingsPage>
  );
}
const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    intro: {
      marginHorizontal: theme.gutter,
      marginTop: theme.space.sm,
      gap: theme.space.md,
    },
    // 沿用原配对页的说明、标题和地址字号，只调整布局与地址字重。
    lead: { ...theme.typography.description, color: theme.color.text },
    destination: { gap: theme.space.xs },
    teamName: { ...theme.typography.title, color: theme.color.text },
    server: {
      ...theme.typography.caption,
      ...theme.typography.emphasis,
      color: theme.color.text,
    },
    instruction: {
      ...theme.typography.description,
      color: theme.color.textSecondary,
    },
    card: { marginHorizontal: theme.gutter, marginTop: theme.space.lg },
    body: {
      alignItems: 'center',
      gap: theme.space.xs,
      padding: theme.space.lg,
    },
    cardTitle: { textAlign: 'center' },
    code: {
      ...theme.typography.pairingCode,
      color: theme.color.text,
      textAlign: 'center',
      alignSelf: 'stretch',
    },
    expiry: {
      ...theme.typography.caption,
      color: theme.color.textMuted,
      textAlign: 'center',
    },
    row: { flexDirection: 'row', gap: theme.space.sm, alignItems: 'center' },
    muted: { ...theme.typography.description, color: theme.color.textMuted },
    error: {
      ...theme.typography.body,
      color: theme.color.danger,
      textAlign: 'center',
    },
  });
