/**
 * [INPUT]: 依赖 store/models 的服务端模型目录、主题 token 与 toast。
 * [OUTPUT]: 模型配置页：账号可用模型列表、个人模型编辑入口、添加模型入口。
 * [POS]: 设置页「模型配置」的下钻页；读写全部走控制面 HTTP，不依赖设备在线。
 * [PROTOCOL]: 目录 GET /api/v1/models（src/api/models）；个人模型 POST/PUT/DELETE。
 *             这里不再写「默认模型 / 思考强度」——服务端没有这两项偏好，
 *             模型选择在新建任务与对话页进行。
 */

import React, { useCallback, useMemo, useRef } from 'react';
import {
  ActivityIndicator,
  Animated,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { HapticPressable } from '../ui/HapticPressable';

import { groupModelsBySource, type RemoteModel } from '../api/models';
import { formatContextWindow as formatContext } from '../lib/model-text';
import { ModelIcon } from '../components/ModelIcon';
import {
  ScreenDescription,
  ScreenNav,
  ScreenTitle,
} from '../components/ScreenHeader';
import { SettingsSection } from '../components/SettingsSection';
import { useModelCatalog } from '../store/models';
import { Icon } from '../ui/Icon';
import { type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

/**
 * 模型行副标题，例如「200K 上下文 · 工具调用」。
 *
 * 分享来的模型在最后补一句「分享自 张三」：目录里既有自己的也有别人分享的，
 * 分组只说了「他人分享」，不写名字还得点进去才知道是谁的。
 */
export function modelSummary(model: RemoteModel): string {
  const parts = [`${formatContext(model.contextWindow)} 上下文`, '工具调用'];
  if (model.supportsVision) parts.push('图片');
  if (!model.mine && model.ownership === 'user' && model.ownerName) {
    parts.push(`分享自 ${model.ownerName}`);
  }
  return parts.join(' · ');
}

/**
 * 目录行的分组归属。
 *
 * 与 toModelOption 里推 source 的规则一致（系统 → system，个人且是我的 →
 * mine，其余个人 → shared），单独抽出来是因为这里处理的是 RemoteModel
 * 而不是 ModelOption，两边不能共用同一次类型转换。
 */
function sourceOf(model: RemoteModel): 'mine' | 'shared' | 'system' {
  if (model.ownership === 'system') return 'system';
  return model.mine ? 'mine' : 'shared';
}

export interface ModelScreenProps {
  onBack(): void;
  /** 添加个人模型 */
  onAdd(): void;
  /** 编辑自己的模型 */
  onEdit(modelId: string): void;
}

export function ModelScreen({
  onBack,
  onAdd,
  onEdit,
}: ModelScreenProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const insets = useSafeAreaInsets();
  /** 页头的折叠动画由它驱动：大标题随滚动淡出，导航行里的小标题接棒 */
  const scrollY = useRef(new Animated.Value(0)).current;
  const { models, loading, ready, error, reload } = useModelCatalog();

  const refresh = useCallback(() => {
    reload().catch(() => undefined);
  }, [reload]);

  const showEmpty = ready && models.length === 0;

  /*
    按来源分组。

    直接对 RemoteModel 分组而不是先转 ModelOption 再按 id 找回原对象：
    这里渲染的是目录行（要用 baseUrl、supportsReasoning 等字段），
    转一道既多一次 O(n²) 查找，又多一个「非空断言」的假保证。
  */
  const groupedModels = useMemo(
    () =>
      groupModelsBySource(
        models.map(model => ({ ...model, source: sourceOf(model) })),
      ),
    [models],
  );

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
        showsVerticalScrollIndicator={false}
      >
        <ScreenDescription text="模型来自服务端账号目录。个人模型可以增删改，密钥只写入服务端。" />

        {models.length === 0 && !ready ? (
          <SettingsSection label="可用模型" testID="models-section-list">
            <View style={styles.loadingBox} testID="models-loading">
              <ActivityIndicator color={theme.color.textMuted} />
              <Text style={styles.emptyHint}>正在读取模型目录…</Text>
            </View>
          </SettingsSection>
        ) : showEmpty ? (
          <SettingsSection label="可用模型" testID="models-section-list">
            <View style={styles.empty} testID="models-empty">
              <Text style={styles.emptyText}>
                {error
                  ? '读取模型目录失败，检查登录状态或服务端地址后重试'
                  : '账号下还没有可用模型 · 点下方「添加个人模型」接入自己的上游'}
              </Text>
              {error ? (
                <Text style={styles.emptyHint}>{error.code}</Text>
              ) : null}
              <HapticPressable
                accessibilityRole="button"
                testID="models-retry"
                disabled={loading}
                onPress={refresh}
                style={({ pressed }) => [
                  styles.retry,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={styles.retryText}>重试</Text>
              </HapticPressable>
            </View>
          </SettingsSection>
        ) : (
          /*
            按「我的 → 他人分享 → 系统」分三张卡片。

            以前三组塞在一张卡里，靠组内小标题分隔：组头是卡内的灰色小字，
            和行标题挤在同一块白底上，读起来像「一张很长的列表被切开三次」。
            现在每组自成一张卡，组名提到卡片外，与设置页的「偏好 / 能力 / 关于」
            同一种版式，一眼能数出有几类模型。

            归属只靠组名表达：行尾再挂一枚「我的 / 分享 / 系统」的徽标
            是重复信息，十一行就有十一枚，右侧被徽标占满了。
          */
          groupedModels.map(group => (
            <SettingsSection
              key={group.source}
              label={group.title}
              value={`${group.models.length} 个`}
              testID={`models-group-${group.source}`}
            >
              {group.models.map((model, index) => {
                const editable = model.mine;
                return (
                  <HapticPressable
                    key={model.id}
                    testID={`models-option-${model.id}`}
                    accessibilityRole={editable ? 'button' : undefined}
                    accessibilityLabel={
                      editable
                        ? `${model.displayName}，我的模型，点按编辑`
                        : model.displayName
                    }
                    disabled={!editable}
                    onPress={() => onEdit(model.id)}
                    style={({ pressed }) => [
                      styles.modelRow,
                      index > 0 && styles.rowDivider,
                      pressed && editable && styles.modelRowPressed,
                    ]}
                  >
                    <ModelIcon
                      modelId={model.modelId}
                      displayName={model.displayName}
                      size={40}
                    />
                    <View style={styles.modelBody}>
                      <Text numberOfLines={1} style={styles.modelName}>
                        {model.displayName}
                      </Text>
                      <Text numberOfLines={1} style={styles.modelMeta}>
                        {modelSummary(model)}
                      </Text>
                    </View>
                    {editable ? (
                      <Icon
                        name="chevron-right"
                        size={12}
                        color={theme.color.textFaint}
                      />
                    ) : null}
                  </HapticPressable>
                );
              })}
            </SettingsSection>
          ))
        )}

        {error && models.length > 0 ? (
          <Text style={styles.hint}>目录刷新失败，上面是上次读到的结果。</Text>
        ) : null}

        <HapticPressable
          testID="models-add"
          accessibilityRole="button"
          accessibilityLabel="添加个人模型"
          onPress={onAdd}
          style={({ pressed }) => [styles.add, pressed && styles.pressed]}
        >
          <Icon name="plus" size={12} color={theme.color.primary} />
          <Text style={styles.addText}>添加个人模型</Text>
        </HapticPressable>

        <Text style={styles.foot}>
          系统模型由管理员维护；分享来的模型只读。个人模型保存到服务端后，
          新建任务与会话内切换模型都会拿到最新目录。
        </Text>
      </Animated.ScrollView>

      <ScreenTitle title="模型配置" scrollY={scrollY} />

      <ScreenNav
        backTestID="models-back"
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

    /*
      分组头：组名 + 条数。

      放在 SettingsSection 内部、行之上，与任务列表的「今天 / 昨天」同一套
      视觉语言：小号大写间距的字 + 等宽计数，用户不必读徽标就知道自己在哪一组。
    */
    /* 模型行 */
    modelRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.space.gap - 2,
      minHeight: 56,
      paddingHorizontal: theme.space.gap,
      paddingVertical: theme.space.sm,
    },
    rowDivider: {
      borderTopWidth: theme.hairline,
      borderTopColor: theme.color.border,
    },
    modelRowPressed: { backgroundColor: theme.color.cardPressed },
    modelBody: { flex: 1, minWidth: 0 },
    modelName: {
      fontSize: theme.font.rowTitle,
      fontWeight: theme.weight.medium,
      letterSpacing: -0.1,
      color: theme.color.text,
    },
    modelMeta: {
      marginTop: 2,
      fontSize: theme.font.micro,
      color: theme.color.textMuted,
    },
    /* 空态与加载 */
    empty: {
      alignItems: 'center',
      gap: theme.space.sm,
      paddingHorizontal: theme.space.md,
      paddingVertical: theme.space.lg,
    },
    emptyText: {
      fontSize: theme.font.tiny,
      lineHeight: theme.lineHeight.caption,
      color: theme.color.textMuted,
      textAlign: 'center',
    },
    emptyHint: { fontSize: theme.font.meta, color: theme.color.textFaint },
    loadingBox: {
      alignItems: 'center',
      gap: theme.space.sm,
      paddingVertical: theme.space.lg,
    },
    retry: {
      paddingHorizontal: theme.space.gap,
      paddingVertical: theme.space.xs + 2,
      borderRadius: theme.radius.pill,
      borderWidth: theme.hairline,
      borderColor: theme.color.border,
    },
    retryText: { fontSize: theme.font.tiny, color: theme.color.textSecondary },
    hint: {
      marginTop: theme.space.sm,
      paddingHorizontal: theme.space.md,
      fontSize: theme.font.meta,
      color: theme.color.textFaint,
    },

    /* 添加入口 */
    add: {
      marginTop: theme.space.lg,
      marginHorizontal: theme.space.md,
      height: 44,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.space.sm,
      borderRadius: theme.radius.lg,
      borderWidth: theme.hairline,
      borderColor: theme.color.borderStrong,
    },
    addText: {
      fontSize: theme.font.rowTitle,
      fontWeight: theme.weight.medium,
      color: theme.color.text,
    },

    foot: {
      marginTop: theme.space.lg,
      paddingHorizontal: theme.space.md,
      fontSize: theme.font.meta,
      lineHeight: theme.lineHeight.caption,
      color: theme.color.textFaint,
    },

    pressed: { opacity: 0.7 },
  });

export default ModelScreen;
