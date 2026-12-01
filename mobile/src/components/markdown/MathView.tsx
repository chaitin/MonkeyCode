/**
 * [INPUT]: 依赖 lib/latex 的懒加载与 SVG 归一化、react-native-svg 的 SvgXml 与主题 token。
 * [OUTPUT]: MathBlock：块级公式居中、超宽可横向滚动；行内公式按正文行高摆放；
 *           加载中或排版失败时回退成 TeX 源码。
 * [POS]: Markdown 公式的渲染边界；解析层只保存 TeX 原文，排版在这里发生。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import React, { memo, useEffect, useMemo, useSyncExternalStore } from 'react';
import { ScrollView, StyleSheet, Text, View, type ColorValue } from 'react-native';
import { SvgXml } from 'react-native-svg';

import {
  ensureMathJax,
  isMathJaxReady,
  renderTexToSvg,
  subscribeMathJax,
} from '../../lib/latex';
import { useStyles, useTheme } from '../../ui/ThemeProvider';
import type { Theme } from '../../ui/theme';

export const MathBlock = memo(function MathBlockContent({
  tex,
  display,
  fontSize,
  ink,
}: {
  tex: string;
  /** 块级公式居中独占一行；行内公式跟着正文排 */
  display: boolean;
  fontSize?: number;
  ink?: ColorValue;
}) {
  const theme = useTheme();
  const styles = useStyles(makeStyles);
  const ready = useSyncExternalStore(
    subscribeMathJax,
    isMathJaxReady,
    isMathJaxReady,
  );
  /*
    排版是同步的，放进 effect 让首帧先把文字画出来：MathJax 首次加载要
    解析两兆多的脚本，压在首屏上会明显拖慢进入会话。
  */
  useEffect(() => {
    ensureMathJax();
  }, []);
  const rendered = useMemo(
    () => (ready ? renderTexToSvg(tex, display) : null),
    [ready, tex, display],
  );
  const color = ink ?? theme.color.text;
  if (!rendered) {
    /*
      加载中与排版失败都显示源码：宁可看到 $x$，也不要一块空白。
      MathJax 认识但写错的命令会被它自己画成红色错误块，那种情况
      renderTexToSvg 已经返回 null，同样落到这里。
    */
    return (
      <Text selectable style={styles.source} testID="markdown-math-source">
        {display ? `$$${tex}$$` : `$${tex}$`}
      </Text>
    );
  }
  // viewBox 的单位是 1/1000 em，乘正文字号得到像素
  const scale = (fontSize ?? theme.typography.messageBody.fontSize) / 1000;
  const size = {
    width: rendered.width * scale,
    height: rendered.height * scale,
  };
  if (!display) {
    return (
      <View testID="markdown-math" collapsable={false}
        // 原生文本把附件底边贴到行基线；让 SVG 内的 y=0 对齐该基线。
        style={[size, { transform: [{ translateY: scale * rendered.depth }] }]}
        accessibilityLabel={tex}>
        <SvgXml xml={rendered.xml} {...size} color={color} />
      </View>
    );
  }
  return (
    <View testID="markdown-math" style={styles.display}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.displayContent}
      >
        <SvgXml xml={rendered.xml} {...size} color={color} />
      </ScrollView>
    </View>
  );
});

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    display: { alignSelf: 'stretch', marginVertical: theme.space.xs },
    // 比容器窄时居中，宽了才横向滚动，不会把公式挤在左边
    displayContent: {
      flexGrow: 1,
      justifyContent: 'center',
      alignItems: 'center',
    },
    source: { ...theme.typography.code, color: theme.color.textMuted },
  });

