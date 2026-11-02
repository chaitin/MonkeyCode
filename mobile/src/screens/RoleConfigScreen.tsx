/**
 * [INPUT]: 依赖 store/role 的角色配置读写、native/file-transfer 的图片选择与主题 token。
 * [OUTPUT]: 角色配置页：用户消息与助手消息两套头像 / 昵称，各带实时预览。
 * [POS]: 设置页「角色配置」的下钻页；写的是本机存储，不经过服务端与设备。
 * [PROTOCOL]: 头像复用 MonkeyFileTransfer.pick（Android），拿到的 uri 已申请持久读权限；
 *             其它平台没有该原生模块时只允许改昵称。
 */

import React, { useCallback, useState, useRef } from 'react';
import {
  Animated,
  Image,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';

import {
  ScreenDescription,
  ScreenNav,
  ScreenTitle,
} from '../components/ScreenHeader';
import { SettingsSection } from '../components/SettingsSection';
import { fileTransferSupported, pickImage } from '../native/file-transfer';
import {
  DEFAULT_ROLE_NAME,
  DEFAULT_USER_ROLE_NAME,
  NICKNAME_MAX,
  currentRoleConfig,
  saveRoleConfig,
  type RoleProfile,
} from '../store/role';
import { IconGlyph } from '../ui/IconGlyph';
import { monoFont, type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { showToast } from '../ui/toast';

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
      <Text style={styles.avatarInitial}>{initial || '我'}</Text>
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
    } catch {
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
          size={72}
          brand={prefix === 'role-assistant'}
          initial={role.nickname?.trim().slice(0, 1) || undefined}
        />
        <View style={styles.avatarActions}>
          {canPickImage ? (
            <>
              <HapticPressable
                testID={`${prefix}-pick`}
                accessibilityRole="button"
                accessibilityLabel={role.avatarUri ? '更换头像' : '上传头像'}
                disabled={picking}
                onPress={() => {
                  pickAvatar().catch(() => undefined);
                }}
                style={({ pressed }) => [
                  styles.secondary,
                  pressed && styles.pressed,
                ]}>
                <IconGlyph name="plus" size={13} color={theme.color.text} />
                <Text style={styles.secondaryText}>
                  {picking ? '选择中…' : role.avatarUri ? '更换' : '上传图片'}
                </Text>
              </HapticPressable>
              {role.avatarUri ? (
                <HapticPressable
                  testID={`${prefix}-clear`}
                  accessibilityRole="button"
                  accessibilityLabel="移除头像"
                  onPress={() => onChange({ ...role, avatarUri: undefined })}
                  style={({ pressed }) => [
                    styles.secondary,
                    pressed && styles.pressed,
                  ]}>
                  <Text style={styles.secondaryText}>移除</Text>
                </HapticPressable>
              ) : null}
            </>
          ) : (
            <Text style={styles.hint}>当前平台暂不支持选择图片，昵称仍可以改。</Text>
          )}
        </View>
      </View>

      <View style={styles.field}>
        <View style={styles.fieldHead}>
          <Text style={styles.fieldLabel}>昵称</Text>
          <Text style={styles.fieldHint}>
            {(role.nickname ?? '').trim().length}/{NICKNAME_MAX}
          </Text>
        </View>
        <TextInput
          testID={`${prefix}-nickname`}
          value={role.nickname ?? ''}
          onChangeText={text => onChange({ ...role, nickname: text })}
          maxLength={NICKNAME_MAX}
          placeholder={defaultName}
          placeholderTextColor={theme.color.textFaint}
          autoCorrect={false}
          style={styles.input}
        />
        <Text style={styles.hint}>清空即为默认名称（{defaultName}）。</Text>
      </View>
    </>
  );
}

export function RoleConfigScreen({
  onBack,
  onDone,
}: RoleConfigScreenProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const insets = useSafeAreaInsets();
  /** 页头的折叠动画由它驱动 */
  const scrollY = useRef(new Animated.Value(0)).current;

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
      showToast('角色配置已保存');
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
    showToast('已恢复默认');
  }, [saving]);

  const userPreviewName = user.nickname?.trim() || DEFAULT_USER_ROLE_NAME;
  // 与 UserMessage 同一判据：昵称与头像都没有时整行不出现
  const userConfigured = Boolean(user.nickname?.trim() || user.avatarUri);
  const assistantPreviewName = assistant.nickname?.trim() || DEFAULT_ROLE_NAME;

  return (
    <View style={styles.screen}>
      <Animated.ScrollView
        onScroll={Animated.event(
          [{ nativeEvent: { contentOffset: { y: scrollY } } }],
          { useNativeDriver: true },
        )}
        scrollEventThrottle={16}
        contentContainerStyle={[
          styles.body,
          {
            paddingTop: theme.navHeight + theme.titleBlock + insets.top,
            paddingBottom: theme.space.xl,
          },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}>
        <ScreenDescription text="分别设置你和助手的昵称与头像，只影响这台手机。" />

        {/* 用户消息：配置了才有气泡上方那一行，预览与真实渲染保持一致 */}
        <SettingsSection label="用户消息" padded testID="role-user-preview">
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
              <Text style={styles.userBubbleText}>这是你发出的消息</Text>
            </View>
            {userConfigured ? null : (
              <Text style={[styles.hint, styles.previewHint]}>
                填了昵称或上传头像后，气泡上方会显示一行右对齐的头像和昵称。
              </Text>
            )}
          </View>
        </SettingsSection>

        <SettingsSection label="用户头像与名称" padded testID="role-user-form">
          <RoleEditor
            prefix="role-user"
            role={user}
            defaultName={DEFAULT_USER_ROLE_NAME}
            onChange={setUser}
          />
        </SettingsSection>

        {/* 助手消息：名行在气泡上方左对齐 */}
        <SettingsSection label="助手消息" padded testID="role-assistant-preview">
          <View style={styles.assistantPreview}>
            <RoleAvatar uri={assistant.avatarUri} size={22} brand />
            <Text numberOfLines={1} style={styles.previewName}>
              {assistantPreviewName}
            </Text>
            <Text style={styles.previewTime}>11:52</Text>
          </View>
        </SettingsSection>

        <SettingsSection
          label="助手头像与名称"
          padded
          testID="role-assistant-form">
          <RoleEditor
            prefix="role-assistant"
            role={assistant}
            defaultName={DEFAULT_ROLE_NAME}
            onChange={setAssistant}
          />
        </SettingsSection>

        <HapticPressable
          testID="role-config-save"
          accessibilityRole="button"
          accessibilityLabel="保存角色配置"
          disabled={saving}
          onPress={() => {
            save().catch(() => undefined);
          }}
          style={({ pressed }) => [
            styles.save,
            saving && styles.disabled,
            pressed && styles.pressed,
          ]}>
          <Text style={styles.saveText}>{saving ? '保存中…' : '保存'}</Text>
        </HapticPressable>

        <HapticPressable
          testID="role-config-reset"
          accessibilityRole="button"
          accessibilityLabel="恢复默认角色"
          disabled={saving}
          onPress={() => {
            reset().catch(() => undefined);
          }}
          style={({ pressed }) => [
            styles.reset,
            saving && styles.disabled,
            pressed && styles.pressed,
          ]}>
          <Text style={styles.resetText}>恢复默认</Text>
        </HapticPressable>
      </Animated.ScrollView>

      <ScreenTitle title="角色配置" scrollY={scrollY} />

      <ScreenNav
        backTestID="role-config-back"
        onBack={onBack}
        scrollY={scrollY}
      />
    </View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: theme.color.bg },
    body: { paddingTop: theme.space.sm },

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
      fontSize: theme.font.rowTitle,
      color: theme.color.primaryForeground,
    },

    assistantPreview: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.sm - 1,
      paddingVertical: theme.space.xs,
    },
    previewName: {
      flexShrink: 1,
      fontSize: theme.font.meta,
      color: theme.color.textSecondary,
    },
    previewTime: {
      fontFamily: monoFont,
      fontSize: theme.font.micro,
      color: theme.color.textFaint,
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
      fontSize: 16,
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
      height: 32,
      paddingHorizontal: theme.space.gap,
      borderRadius: theme.radius.md,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
      backgroundColor: theme.color.bgSubtle,
    },
    secondaryText: { fontSize: theme.font.caption, color: theme.color.text },

    field: { marginTop: theme.space.md, gap: theme.space.xs + 2 },
    fieldHead: {
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'space-between',
    },
    fieldLabel: { fontSize: theme.font.micro, color: theme.color.textMuted },
    fieldHint: {
      fontFamily: monoFont,
      fontSize: theme.font.micro,
      color: theme.color.textFaint,
    },
    input: {
      minHeight: 40,
      borderRadius: theme.radius.md,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
      backgroundColor: theme.color.bgSubtle,
      paddingHorizontal: theme.space.gap,
      paddingVertical: theme.space.sm,
      fontSize: theme.font.body,
      color: theme.color.text,
    },
    hint: {
      fontSize: theme.font.micro,
      lineHeight: theme.lineHeight.caption,
      color: theme.color.textFaint,
    },

    save: {
      marginTop: theme.space.lg,
      marginHorizontal: theme.space.md,
      height: theme.pillHeight,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: theme.radius.lg,
      backgroundColor: theme.color.primary,
    },
    saveText: {
      fontSize: theme.font.body,
      fontWeight: theme.weight.medium,
      color: theme.color.primaryForeground,
    },
    reset: {
      marginTop: theme.space.gap,
      marginHorizontal: theme.space.md,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: theme.radius.lg,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
    },
    resetText: {
      fontSize: theme.font.rowTitle,
      color: theme.color.textSecondary,
    },
    disabled: { opacity: 0.5 },
    pressed: { opacity: 0.7 },
  });

export default RoleConfigScreen;
