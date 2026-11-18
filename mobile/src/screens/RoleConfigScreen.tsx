/**
 * [INPUT]: 依赖 store/role 的角色配置读写、native/file-transfer 的图片选择与主题 token。
 * [OUTPUT]: 角色配置页：用户消息与助手消息两套头像 / 昵称，各带实时预览。
 * [POS]: 设置页「角色配置」的下钻页；写的是本机存储，不经过服务端与设备。
 * [PROTOCOL]: 头像复用 MonkeyFileTransfer.pick（Android），拿到的 uri 已申请持久读权限；
 *             其它平台没有该原生模块时只允许改昵称。
 */

import React, { useCallback, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import {
  SettingsPressable,
  SettingsInput,
  SettingsField,
  SettingsButton,
} from '../ui/settings/controls';

import { SettingsSection } from '../ui/settings/SettingsSection';
import { SettingsPage } from '../ui/settings/SettingsPage';
import { fileTransferSupported, pickImage } from '../native/file-transfer';
import {
  DEFAULT_ROLE_NAME,
  DEFAULT_USER_ROLE_NAME,
  NICKNAME_MAX,
  currentRoleConfig,
  saveRoleConfig,
  type RoleProfile,
} from '../store/role';
import { useUI } from '../store/ui';
import { Icon } from '../ui/Icon';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { showToast } from '../ui/toast';
import { createLogger, describeError } from '../lib/log';
import { t } from '../i18n';

const log = createLogger('role-config');

export interface RoleConfigScreenProps {
  onBack(): void;
  /** 保存成功后调用；App 用它回设置页 */
  onDone(): void;
}

/** 头像预览：图片加载失败时静默回落到品牌块，和对话页同一套降级。 */
function RoleAvatar({
  uri,
  size = 72,
  brand,
  initial,
}: {
  uri?: string;
  size?: number;
  /** true 画三竖条品牌块（助手侧） */
  brand?: boolean;
  /** 无图无品牌块时显示的首字（用户侧） */
  initial?: string;
}): React.JSX.Element {
  const styles = useStyles(makeStyles);
  const [failed, setFailed] = useState(false);

  const box = { width: size, height: size, borderRadius: size / 6 };
  if (uri && !failed) {
    return (
      <Image
        source={{ uri }}
        style={[styles.avatar, box]}
        onError={() => setFailed(true)}
      />
    );
  }
  if (brand) {
    return (
      <View style={[styles.avatar, box]}>
        <View style={styles.brandBars}>
          <View style={[styles.bar, styles.barShort]} />
          <View style={[styles.bar, styles.barTall]} />
          <View style={[styles.bar, styles.barMid]} />
        </View>
      </View>
    );
  }
  return (
    <View style={[styles.avatar, box]}>
      <Text style={styles.avatarInitial}>{initial || t('role.me')}</Text>
    </View>
  );
}

/** 一套角色的编辑区：头像 + 昵称；两段共用，避免抄两遍。 */
function RoleEditor({
  prefix,
  role,
  defaultName,
  onChange,
}: {
  /** testID 前缀：role-user / role-assistant */
  prefix: string;
  role: RoleProfile;
  defaultName: string;
  onChange(next: RoleProfile): void;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const [picking, setPicking] = useState(false);

  /** 当前平台能不能选图；三端都有原生模块，缺模块时退化成只能改昵称。 */
  const canPickImage = fileTransferSupported();

  const pickAvatar = useCallback(async (): Promise<void> => {
    if (picking) return;
    setPicking(true);
    try {
      /*
        用 pickImage 而不是 pickFile：头像在相册里，文档选择器（Files / 文件管理）
        翻不到照片。原生侧已经把选中的图复制进应用私有目录，所以这个 uri
        在重启后依然有效，也不怕用户删掉相册原图。
      */
      const picked = await pickImage();
      if (!picked) return;
      onChange({ ...role, avatarUri: picked.uri });
    } catch (error) {
      // 以前这里是空 catch：鸿蒙上选完图失败只剩一句提示，日志里查不到原因。
      log.warn('选择头像失败', describeError(error));
      showToast('选图失败，重试一次');
    } finally {
      setPicking(false);
    }
  }, [onChange, picking, role]);

  return (
    <>
      <View style={styles.avatarRow}>
        <RoleAvatar
          uri={role.avatarUri}
          size={56}
          brand={prefix === 'role-assistant'}
          initial={role.nickname?.trim().slice(0, 1) || undefined}
        />
        <View style={styles.avatarActions}>
          {canPickImage ? (
            <>
              <SettingsPressable
                testID={`${prefix}-pick`}
                accessibilityRole="button"
                accessibilityLabel={
                  role.avatarUri ? t('role.changeAvatar') : t('role.uploadAvatar')
                }
                disabled={picking}
                onPress={() => {
                  pickAvatar().catch(() => undefined);
                }}
                style={({ pressed }) => [
                  styles.secondary,
                  pressed && styles.pressed,
                ]}
              >
                <Icon name="plus" size={13} color={theme.color.text} />
                <Text style={styles.secondaryText}>
                  {picking
                    ? t('role.picking')
                    : role.avatarUri
                    ? t('role.change')
                    : t('role.uploadImage')}
                </Text>
              </SettingsPressable>
              {role.avatarUri ? (
                <SettingsPressable
                  testID={`${prefix}-clear`}
                  accessibilityRole="button"
                  accessibilityLabel={t('role.removeAvatar')}
                  onPress={() => onChange({ ...role, avatarUri: undefined })}
                  style={({ pressed }) => [
                    styles.secondary,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={styles.secondaryText}>{t('role.remove')}</Text>
                </SettingsPressable>
              ) : null}
            </>
          ) : (
            <Text style={styles.hint}>
              {t('appearance.noImagePick')}
            </Text>
          )}
        </View>
      </View>

      <SettingsField
        label={t('role.nickname')}
        description={t('role.nicknameHint', { name: defaultName, count: (role.nickname ?? '').trim().length, max: NICKNAME_MAX })}
      >
        <SettingsInput
          testID={`${prefix}-nickname`}
          value={role.nickname ?? ''}
          onChangeText={text => onChange({ ...role, nickname: text })}
          maxLength={NICKNAME_MAX}
          placeholder={defaultName}
          placeholderTextColor={theme.color.textFaint}
          autoCorrect={false}
          style={styles.input}
        />
      </SettingsField>
    </>
  );
}

/**
 * 预览框：像输入框一样无边框、同底色，铺一层用户配置的对话背景（含透明度），
 * 让这里看到的就是真实对话页的效果。
 */
function PreviewFrame({
  testID,
  children,
}: {
  testID: string;
  children: React.ReactNode;
}): React.JSX.Element {
  const styles = useStyles(makeStyles);
  const { chatBackground, chatBackgroundOpacity } = useUI();
  return (
    <View style={styles.preview} testID={testID}>
      {chatBackground ? (
        <Image
          testID={`${testID}-background`}
          source={{ uri: chatBackground }}
          resizeMode="cover"
          style={[styles.previewImage, { opacity: chatBackgroundOpacity }]}
        />
      ) : null}
      {children}
    </View>
  );
}

export function RoleConfigScreen({
  onBack,
  onDone,
}: RoleConfigScreenProps): React.JSX.Element {
  const styles = useStyles(makeStyles);

  const initial = currentRoleConfig();
  const [user, setUser] = useState<RoleProfile>(initial.user ?? {});
  const [assistant, setAssistant] = useState<RoleProfile>(
    initial.assistant ?? {},
  );
  const [saving, setSaving] = useState(false);

  const save = useCallback(async (): Promise<void> => {
    if (saving) return;
    setSaving(true);
    try {
      await saveRoleConfig({ user, assistant });
      showToast(t('role.saved'));
      onDone();
    } finally {
      setSaving(false);
    }
  }, [assistant, onDone, saving, user]);

  const reset = useCallback(async (): Promise<void> => {
    if (saving) return;
    setUser({});
    setAssistant({});
    await saveRoleConfig(null);
    showToast(t('role.restored'));
  }, [saving]);

  const userPreviewName = user.nickname?.trim() || DEFAULT_USER_ROLE_NAME;
  // 与 UserMessage 同一判据：昵称与头像都没有时整行不出现
  const userConfigured = Boolean(user.nickname?.trim() || user.avatarUri);
  const assistantPreviewName = assistant.nickname?.trim() || DEFAULT_ROLE_NAME;

  return (
    <SettingsPage
      title={t('role.title')}
      onBack={onBack}
      backTestID="role-config-back"
      description={t('role.hint')}
      footer={
        <View style={styles.footerActions}>
          <SettingsButton
            variant="secondary"
            testID="role-config-reset"
            accessibilityLabel={t('vx.restoreDefault')}
            disabled={saving}
            onPress={() => {
              reset().catch(() => undefined);
            }}
            style={styles.reset}
          >
            <SettingsButton.Label style={styles.resetText}>
              {t('vx.restoreDefault')}
            </SettingsButton.Label>
          </SettingsButton>
          <SettingsButton
            testID="role-config-save"
            accessibilityLabel={t('role.save')}
            disabled={saving}
            onPress={() => {
              save().catch(() => undefined);
            }}
            style={styles.save}
          >
            <SettingsButton.Label style={styles.saveText}>
              {saving ? t('role.saving') : t('role.save')}
            </SettingsButton.Label>
          </SettingsButton>
        </View>
      }
    >
      <SettingsSection
        label={t('role.yourLook')}
        padded
        testID="role-user-form"
      >
        <RoleEditor
          prefix="role-user"
          role={user}
          defaultName={DEFAULT_USER_ROLE_NAME}
          onChange={setUser}
        />
        <PreviewFrame testID="role-user-preview">
          <View style={styles.userPreview}>
            {userConfigured ? (
              <View style={styles.userWho}>
                <Text numberOfLines={1} style={styles.previewName}>
                  {userPreviewName}
                </Text>
                <RoleAvatar
                  uri={user.avatarUri}
                  size={22}
                  initial={user.nickname?.trim().slice(0, 1) || undefined}
                />
              </View>
            ) : null}
            <View style={styles.userBubble}>
              <Text style={styles.userBubbleText}>{t('role.yourMessage')}</Text>
            </View>
          </View>
        </PreviewFrame>
      </SettingsSection>
      <SettingsSection
        label={t('role.assistantLook')}
        padded
        testID="role-assistant-form"
      >
        <RoleEditor
          prefix="role-assistant"
          role={assistant}
          defaultName={DEFAULT_ROLE_NAME}
          onChange={setAssistant}
        />
        <PreviewFrame testID="role-assistant-preview">
          <View style={styles.assistantWho}>
            <RoleAvatar uri={assistant.avatarUri} size={22} brand />
            <Text numberOfLines={1} style={styles.previewName}>
              {assistantPreviewName}
            </Text>
          </View>
          <Text style={styles.assistantMessage}>{t('role.greeting')}</Text>
        </PreviewFrame>
      </SettingsSection>
    </SettingsPage>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    footerActions: { flexDirection: 'row', gap: 12 },
    preview: {
      marginTop: theme.space.md,
      padding: theme.space.gap,
      borderRadius: theme.radius.md,
      backgroundColor: theme.color.bgSubtle,
      overflow: 'hidden',
    },
    previewImage: { ...StyleSheet.absoluteFillObject },
    assistantMessage: {
      marginTop: 8,
      ...theme.typography.body,
      color: theme.color.text,
    },

    /* 用户侧预览：右对齐的身份行 + 主题色气泡，与对话页一致 */
    userPreview: { alignItems: 'flex-end' },
    /* 预览与对话页同一条宽度规则：上限在外层，气泡随内容撑开 */
    previewHint: { marginTop: theme.space.sm, textAlign: 'right' },
    userWho: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm - 2,
      marginBottom: theme.space.xs + 1,
    },
    userBubble: {
      alignSelf: 'flex-end',
      maxWidth: '86%',
      backgroundColor: theme.color.primary,
      borderTopLeftRadius: 16,
      borderTopRightRadius: 16,
      borderBottomRightRadius: 5,
      borderBottomLeftRadius: 16,
      paddingHorizontal: 13,
      paddingVertical: 10,
    },
    userBubbleText: {
      ...theme.typography.body,
      color: theme.color.primaryForeground,
    },

    assistantWho: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm - 1,
      paddingVertical: theme.space.xs,
    },
    previewName: {
      flexShrink: 1,
      ...theme.typography.caption,
      color: theme.color.textSecondary,
    },

    avatarRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.md,
    },
    avatar: {
      backgroundColor: theme.color.bgPressed,
      alignItems: 'center',
      justifyContent: 'center',
      overflow: 'hidden',
    },
    brandBars: { flexDirection: 'row', alignItems: 'center', gap: 3 },
    bar: {
      width: 4,
      borderRadius: 2,
      backgroundColor: theme.color.textSecondary,
    },
    barShort: { height: 10 },
    barTall: { height: 19 },
    barMid: { height: 14 },
    avatarInitial: {
      ...theme.typography.label,
      color: theme.color.textFaint,
    },

    avatarActions: {
      flex: 1,
      minWidth: 0,
      gap: theme.space.xs + 2,
      alignItems: 'flex-start',
    },
    secondary: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      minHeight: 40,
      paddingHorizontal: theme.space.gap,
      borderRadius: theme.radius.md,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
      backgroundColor: theme.color.bgSubtle,
    },
    secondaryText: {
      ...theme.typography.label,
      color: theme.color.text,
    },

    field: { marginTop: theme.space.md, gap: theme.space.xs + 2 },
    fieldHead: {
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'space-between',
    },
    fieldLabel: {
      ...theme.typography.section,
      color: theme.color.textMuted,
    },
    fieldHint: {
      ...theme.typography.description,
      color: theme.color.textFaint,
    },
    input: {
      minHeight: 52 * theme.scale,
      borderRadius: 12 * theme.scale,
      borderWidth: 0,
      backgroundColor: theme.color.bgSubtle,
      paddingHorizontal: theme.space.gap,
      paddingVertical: theme.space.sm,
      ...theme.typography.inputSingleLine,
      color: theme.color.text,
    },
    hint: {
      ...theme.typography.description,
      color: theme.color.textFaint,
    },

    save: {
      flex: 1,
      height: 52,
      borderRadius: 14,
      backgroundColor: theme.color.primary,
    },
    saveText: {
      ...theme.typography.label,
      color: theme.color.primaryForeground,
    },
    reset: {
      width: 112,
      height: 52,
      borderRadius: 14,
      backgroundColor: theme.color.bgPressed,
    },
    resetText: {
      ...theme.typography.label,
      color: theme.color.textSecondary,
    },
    disabled: { opacity: 0.5 },
    pressed: { opacity: 0.7 },
  });

export default RoleConfigScreen;
