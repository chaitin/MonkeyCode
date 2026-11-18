/** Title operations share the desktop rename RPC and HeroUI form controls. */
import React, { useEffect, useRef, useState } from 'react';
import { Keyboard, StyleSheet, Text, View } from 'react-native';
import { Dialog } from 'heroui-native/dialog';
import { NativeTitleContextMenu } from './NativeTitleContextMenu';
import { DrawerPanBoundary } from './ConversationDrawer';
import { renameSessionTitle } from '../store/chat';
import { sessionTitleSource } from '../store/sessions';
import { copyText } from '../lib/clipboard';
import {
  SettingsButton,
  SettingsInput,
  useAppPortalHost,
} from '../ui/settings/controls';
import { useStyles } from '../ui/ThemeProvider';
import type { Theme } from '../ui/theme';
import { showToast } from '../ui/toast';
import { t } from '../i18n';

type Edit = {
  key: number;
  machineId: string;
  sessionId: string;
  value: string;
  manual: boolean;
  saving: boolean;
  error?: string;
};
export function TaskTitleMenu({
  machineId,
  sessionId,
  title,
  children,
}: {
  machineId: string;
  sessionId: string;
  title: string;
  children: React.ReactElement;
}) {
  const styles = useStyles(makeStyles);
  const hostName = useAppPortalHost();
  const [edit, setEdit] = useState<Edit | null>(null);
  const serial = useRef(0);
  const submitting = useRef<number | null>(null);
  const editing = useRef(edit);
  editing.current = edit;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    setEdit(null);
  }, [machineId, sessionId]);
  const close = () => {
    if (!edit || submitting.current !== edit.key) {
      Keyboard.dismiss();
      setEdit(null);
    }
  };
  const save = async (restore = false) => {
    if (
      !edit ||
      submitting.current === edit.key ||
      (!restore && !edit.value.trim())
    )
      return;
    const captured = edit;
    submitting.current = edit.key;
    setEdit({ ...edit, saving: true, error: undefined });
    try {
      await renameSessionTitle(
        captured.machineId,
        captured.sessionId,
        restore ? '' : captured.value.trim(),
      );
      if (mounted.current && editing.current?.key === captured.key) {
        setEdit(null);
        Keyboard.dismiss();
      }
    } catch {
      if (mounted.current)
        setEdit(current =>
          current?.key === captured.key
            ? { ...current, saving: false, error: t('comp.saveFailed') }
            : current,
        );
    } finally {
      if (submitting.current === captured.key) submitting.current = null;
    }
  };
  return (
    <>
      <NativeTitleContextMenu
        menuKey={`${machineId}:${sessionId}`}
        title={title}
        onAction={action => {
          Keyboard.dismiss();
          if (action === 'copy') {
            try {
              copyText(title);
              showToast(t('comp.titleCopied'));
            } catch {
              showToast(t('comp.copyUnsupported'));
            }
          } else if (action === 'rename') {
            setEdit({
              key: ++serial.current,
              machineId,
              sessionId,
              value: title,
              manual: sessionTitleSource(machineId, sessionId) === 'user',
              saving: false,
            });
          }
        }}
      >
        {children}
      </NativeTitleContextMenu>
      <Dialog
        isOpen={edit !== null}
        onOpenChange={open => {
          if (!open) close();
        }}
      >
        <Dialog.Portal hostName={hostName} disableFullWindowOverlay>
          <Dialog.Overlay />
          <Dialog.Content
            testID="rename-title-dialog"
            accessibilityViewIsModal
            className="p-0 gap-0 shadow-none"
            style={styles.dialog}
            onTouchStart={event => event.stopPropagation()}
          >
            <Dialog.Title style={styles.title}>{t('comp.editTitle')}</Dialog.Title>
            <DrawerPanBoundary>
              <View style={styles.inputBox}>
                <SettingsInput
                  embedded
                  style={styles.input}
                  accessibilityLabel={t('c7.conversationTitle')}
                  testID="rename-title-input"
                  autoFocus
                  multiline
                  numberOfLines={2}
                  submitBehavior="submit"
                  textAlignVertical="top"
                  maxLength={120}
                  value={edit?.value ?? ''}
                  editable={!edit?.saving}
                  returnKeyType="done"
                  onSubmitEditing={() => {
                    save().catch(() => undefined);
                  }}
                  onChangeText={value =>
                    setEdit(current =>
                      current
                        ? {
                            ...current,
                            value: value.replace(/[\r\n]+/g, ' '),
                            error: undefined,
                          }
                        : current,
                    )
                  }
                />
              </View>
            </DrawerPanBoundary>
            {edit?.error ? (
              <Text accessibilityRole="alert" style={styles.error}>
                {edit.error}
              </Text>
            ) : null}
            {edit?.manual ? (
              <SettingsButton
                testID="rename-title-restore"
                variant="ghost"
                style={styles.restore}
                disabled={edit.saving}
                onPress={() => {
                  save(true).catch(() => undefined);
                }}
              >
                <SettingsButton.Label style={styles.restoreText}>
                  {t('vx.restoreAutoTitle')}
                </SettingsButton.Label>
              </SettingsButton>
            ) : null}
            <View style={styles.actions}>
              <SettingsButton
                testID="rename-title-cancel"
                variant="ghost"
                disabled={edit?.saving}
                onPress={close}
                style={styles.button}
              >
                <SettingsButton.Label style={styles.cancelText}>
                  {t('vx.cancel')}
                </SettingsButton.Label>
              </SettingsButton>
              <SettingsButton
                testID="rename-title-save"
                variant="ghost"
                disabled={!edit?.value.trim() || edit.saving}
                onPress={() => {
                  save().catch(() => undefined);
                }}
                style={styles.button}
              >
                <SettingsButton.Label style={styles.saveText}>
                  {edit?.saving ? t('comp.saving') : t('comp.save')}
                </SettingsButton.Label>
              </SettingsButton>
            </View>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog>
    </>
  );
}
const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    dialog: {
      width: '100%',
      alignSelf: 'center',
      maxWidth: 320 * Math.min(theme.scale, 1.15),
      paddingTop: theme.space.md,
      paddingBottom: theme.space.sm,
      paddingLeft: theme.space.md,
      paddingRight: theme.space.md,
      borderRadius: theme.radius.lg,
      backgroundColor: theme.color.card,
    },
    title: {
      ...theme.typography.navigation,
      color: theme.color.text,
      marginBottom: theme.space.md,
    },
    inputBox: {
      minHeight: 68,
      paddingHorizontal: theme.space.gap,
      backgroundColor: theme.color.bgSubtle,
      borderRadius: theme.radius.md,
      justifyContent: 'center',
    },
    input: {
      minHeight: 68,
      maxHeight: 120 * theme.scale,
      paddingHorizontal: 0,
      paddingVertical: theme.space.sm,
      color: theme.color.text,
    },
    error: {
      ...theme.typography.caption,
      color: theme.color.danger,
      marginTop: theme.space.sm,
    },
    restore: {
      minHeight: 36,
      backgroundColor: 'transparent',
      alignSelf: 'flex-start',
      paddingHorizontal: 0,
      marginTop: theme.space.xs,
    },
    restoreText: {
      ...theme.typography.description,
      color: theme.color.textMuted,
    },
    actions: {
      flexDirection: 'row',
      justifyContent: 'flex-end',
      gap: theme.space.xs,
      marginTop: theme.space.sm,
    },
    button: {
      minHeight: 44,
      minWidth: 64,
      paddingHorizontal: theme.space.gap,
      backgroundColor: 'transparent',
    },
    cancelText: { ...theme.typography.label, color: theme.color.textSecondary },
    saveText: { ...theme.typography.label, color: theme.color.primary },
  });
