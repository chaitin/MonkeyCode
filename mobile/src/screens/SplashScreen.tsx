/**
 * [INPUT]: 依赖 assets/splash-icon.png、应用名与主题 token。
 * [OUTPUT]: 启动页：纯色深底 + 居中图标与应用名 + 底部进度条与版本号。
 * [POS]: boot 路由的唯一画面；同时承担「冷启动不闪白」的职责。
 * [PROTOCOL]: 布局见 .monkeyai 原型 01。底色必须与 App 根容器一致，否则切换时会闪。
 */

import React, { useEffect, useRef } from 'react';
import { Animated, Easing, Image, StyleSheet, Text, View } from 'react-native';

import { appName } from '../lib/app-name';
import { monoFont, type Theme } from '../ui/theme';
import { useStyles } from '../ui/ThemeProvider';

/** 启动页最小停留时长。 */
export const SPLASH_MIN_MS = 420;

/** 版本号展示用；与 package.json 的 version 手工对齐。 */
export const SPLASH_VERSION = 'v0.0.1';

export interface SplashScreenProps {
  /** false 时淡出，由父组件在切换路由后卸载 */
  visible?: boolean;
}

/**
 * 启动页。
 *
 * 图标用品牌原图（自带圆角与底色），在纯深底上只露猴脸。
 * 进度条是纯装饰：真实启动没有可上报的进度，做成定速循环，
 * 让「正在恢复会话」这件事有视觉回应，而不是一块静止的画面。
 */
export function SplashScreen({ visible = true }: SplashScreenProps): React.JSX.Element {
  const styles = useStyles(makeStyles);
  const opacity = useRef(new Animated.Value(1)).current;
  const slide = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (visible) {
      opacity.setValue(1);
      return;
    }
    Animated.timing(opacity, {
      toValue: 0,
      duration: 220,
      useNativeDriver: true,
    }).start();
  }, [opacity, visible]);

  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(slide, {
        toValue: 1,
        duration: 1400,
        easing: Easing.inOut(Easing.ease),
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => {
      loop.stop();
      slide.setValue(0);
    };
  }, [slide]);

  return (
    <Animated.View style={[styles.screen, { opacity }]} testID="splash">
      <View style={styles.center} pointerEvents="none">
        <Image
          source={require('../../assets/splash-icon.png')}
          style={styles.icon}
          resizeMode="contain"
          accessible={false}
        />
        <Text style={styles.name} testID="splash-name">
          {appName()}
        </Text>
        <Text style={styles.tagline}>企业级 AI 办公工作台</Text>
      </View>

      <View style={styles.boot} pointerEvents="none">
        <View style={styles.track}>
          <Animated.View
            style={[
              styles.bar,
              {
                transform: [
                  {
                    translateX: slide.interpolate({
                      inputRange: [0, 1],
                      outputRange: [-72, 150],
                    }),
                  },
                ],
              },
            ]}
          />
        </View>
        <View style={styles.bootline}>
          <Text style={styles.hint}>正在恢复上次会话</Text>
          <Text style={[styles.version, { fontFamily: monoFont }]}>{SPLASH_VERSION}</Text>
        </View>
      </View>
    </Animated.View>
  );
}

const makeStyles = (theme: Theme) =>
  StyleSheet.create({
    screen: {
      flex: 1,
      // 与 App 根容器同色：淡出期间露出的是同一块底，不会闪一帧白
      backgroundColor: theme.color.bg,
    },
    center: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 26,
      paddingHorizontal: theme.space.xl,
      paddingBottom: 48,
    },
    icon: {
      width: 80,
      height: 80,
      borderRadius: 22,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.color.borderStrong,
    },
    name: {
      fontSize: 27,
      lineHeight: 34,
      fontWeight: theme.weight.semibold,
      letterSpacing: -0.5,
      color: theme.color.text,
    },
    tagline: {
      marginTop: -14,
      fontSize: 13.5,
      letterSpacing: 0.14,
      color: theme.color.textSecondary,
    },
    boot: {
      paddingHorizontal: theme.space.lg,
      paddingBottom: 36,
      gap: theme.space.gap,
    },
    track: {
      height: 2,
      borderRadius: 2,
      overflow: 'hidden',
      backgroundColor: theme.color.border,
    },
    bar: {
      height: 2,
      width: 72,
      borderRadius: 2,
      backgroundColor: theme.color.text,
    },
    bootline: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    hint: { fontSize: theme.font.tiny, color: theme.color.textMuted },
    version: { fontSize: theme.font.meta, color: theme.color.textFaint },
  });

export default SplashScreen;
