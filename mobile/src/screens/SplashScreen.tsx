/**
 * [INPUT]: 依赖 assets/splash-icon.png、应用名、i18n 文案与主题 token。
 * [OUTPUT]: 启动页：纯色深底 + 居中图标与应用名 + 底部进度条与版本号。
 * [POS]: boot 路由的唯一画面；同时承担「冷启动不闪白」的职责。
 * [PROTOCOL]: iOS 固定深色品牌样式与默认尺寸，和原生启动页保持一致；
 *             原生静态布局见 ios/MonkeyAI/Base.lproj/MonkeySplashScreen.storyboard。
 */

import React, { useEffect, useRef } from 'react';
import {
  Animated,
  Easing,
  Image,
  Platform,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { appName } from '../lib/app-name';
import { t } from '../i18n';
import { APP_VERSION } from '../build';
import { makeTheme, type Theme } from '../ui/theme';
import { useMotionReduced } from '../ui/motion';
import { useStyles } from '../ui/ThemeProvider';
import { oemTagline } from '../oem';
import { currentLocale } from '../i18n';

/** 非原生包版本注入场景的默认展示值。 */
export const SPLASH_VERSION = `v${APP_VERSION}`;
/** OEM 提供标语时优先于 i18n 文案；没有则沿用现有翻译。 */
export const splashTagline = (): string => oemTagline(currentLocale()) || t('app.tagline');

export interface SplashScreenProps {
  /** false 时淡出，由父组件在切换路由后卸载 */
  visible?: boolean;
  /** iOS 由原生传入实际 CFBundleShortVersionString，其余场景使用构建版本。 */
  version?: string;
}

/**
 * 启动页。
 *
 * 图标用品牌原图（自带圆角与底色），在纯深底上只露猴脸。
 * 进度条是纯装饰：真实启动没有可上报的进度，做成定速循环，
 * 让「正在恢复会话」这件事有视觉回应，而不是一块静止的画面。
 */
export function SplashScreen({
  visible = true,
  version = APP_VERSION,
}: SplashScreenProps): React.JSX.Element {
  const motionReduced = useMotionReduced();
  const styles = useStyles(Platform.OS === 'ios' ? makeIOSStyles : makeStyles);
  const opacity = useRef(new Animated.Value(1)).current;
  const slide = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (visible || motionReduced) {
      opacity.setValue(visible ? 1 : 0);
      return;
    }
    const animation = Animated.timing(opacity, {
      toValue: 0,
      duration: 220,
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [motionReduced, opacity, visible]);

  useEffect(() => {
    if (motionReduced || !visible) {
      slide.setValue(0.25);
      return;
    }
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
  }, [motionReduced, slide, visible]);

  return (
    <Animated.View style={[styles.screen, { opacity }]} testID="splash">
      {Platform.OS === 'ios' ? <StatusBar barStyle="light-content" /> : null}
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
        <Text style={styles.tagline}>{splashTagline()}</Text>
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
          <Text style={styles.hint}>{t('app.restoring')}</Text>
          <Text style={styles.version}>{`v${version}`}</Text>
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
      ...theme.typography.display,
      color: theme.color.text,
    },
    tagline: {
      marginTop: -14,
      ...theme.typography.description,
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
    hint: {
      ...theme.typography.caption,
      color: theme.color.textMuted,
    },
    version: {
      ...theme.typography.codeCaption,
      color: theme.color.textFaint,
    },
  });

// 原生启动页不能读取 RN 的外观偏好，交接前后使用同一份默认品牌样式。
const makeIOSStyles = () => {
  const theme = makeTheme('dark');
  const styles = makeStyles(theme);
  return {
    ...styles,
    screen: { ...styles.screen, backgroundColor: '#0f0f0f' },
    hint: { ...styles.hint, ...theme.typography.startupCaption },
    version: { ...styles.version, ...theme.typography.startupCaption },
  };
};

export default SplashScreen;
