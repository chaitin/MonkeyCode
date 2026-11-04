/**
 * [INPUT]: 依赖 src/lib/model-brand 的品牌匹配、src/assets/models 的 PNG 与主题 mode。
 * [OUTPUT]: 模型行首图标：命中品牌显示厂商 logo，认不出时回退首字母方块。
 * [POS]: 模型配置页与模型选择器共用的展示单元；不做任何网络与状态请求。
 * [PROTOCOL]: 图标由 scripts/generate-model-icons.mjs 生成；深色主题取 -dark 白色剪影，
 *             否则 OpenAI / Meta 这类深色 logo 在深色底上会消失。
 */

import React from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';

import { MODEL_ICONS, MODEL_ICONS_DARK } from '../assets/models';
import { modelBrand } from '../lib/model-brand';
import { monoFont, type Theme } from '../ui/theme';
import { useStyles, useTheme } from '../ui/ThemeProvider';

export interface ModelIconProps {
  /** 上游型号；认品牌的首选来源 */
  modelId?: string;
  /** 显示名；只用于首字母回退，不参与品牌匹配 */
  displayName?: string;
  /** 方块边长，默认 40（模型配置页） */
  size?: number;
  /** 覆盖默认 testID（model-icon-<brand> / model-icon-fallback） */
  testID?: string;
}

/** 方形图标里的首字；名字为空时用问号，不留空格子。 */
export function initialOf(name: string): string {
  const first = Array.from(name.trim())[0];
  return first ? first.toUpperCase() : '?';
}

export function ModelIcon({
  modelId,
  displayName,
  size = 40,
  testID,
}: ModelIconProps): React.JSX.Element {
  const theme = useTheme();
  const styles = useStyles(makeStyles);

  /*
    只按上游型号认品牌，**不看显示名**。

    显示名是账号里随便起的：「Claude Mythos 5 掺水版」上游其实是别家的模型，
    按名字匹配就会挂上 Claude 的 logo，比没有图标更误导。
    型号缺失（设备目录不带这个字段）时宁可退回首字母，也不猜。
  */
  const brand = modelId ? modelBrand(modelId) : null;

  if (brand) {
    const source =
      theme.mode === 'dark' ? MODEL_ICONS_DARK[brand] : MODEL_ICONS[brand];
    /*
      厂商 logo 只占方块的 62%，四周留白。

      原尺寸贴满 40 的方块时，logo 与相邻行标题一样大，整列看着是「一堵图标墙」；
      缩到 25 之后与首字母方块的字号配平，也和设置页 26 的图标块同一量级。
    */
    const logo = Math.round(size * 0.62);
    return (
      <View
        testID={testID ?? `model-icon-${brand}`}
        style={[styles.brand, { width: size, height: size }]}
      >
        <Image
          source={source}
          style={{ width: logo, height: logo }}
          resizeMode="contain"
          accessibilityIgnoresInvertColors
        />
      </View>
    );
  }

  return (
    <View
      testID={testID ?? 'model-icon-fallback'}
      style={[
        styles.fallback,
        { width: size, height: size, borderRadius: theme.radius.md },
      ]}
    >
      <Text style={styles.fallbackText}>
        {initialOf(displayName || modelId || '')}
      </Text>
    </View>
  );
}

/** 与模型配置页原来的首字母方块完全一致，只是边长由 props 决定。 */
const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    brand: { alignItems: 'center', justifyContent: 'center' },
    fallback: {
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.color.cardPressed,
    },
    fallbackText: {
      fontFamily: monoFont,
      fontSize: theme.font.micro,
      fontWeight: theme.weight.medium,
      color: theme.color.textSecondary,
    },
  });

export default ModelIcon;
