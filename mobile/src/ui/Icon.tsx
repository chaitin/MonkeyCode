/**
 * [INPUT]: 依赖主题的颜色 token 与 RN 的 View。
 * [OUTPUT]: 一套纯 View 描边图标：箭头、加号、更多、关闭、对勾等。
 * [POS]: 全应用唯一的图标来源。不引入图标库，避免原生依赖与三端字形差异。
 * [PROTOCOL]: 新增图标时同时补 tests/icon.test.ts 的用例；不要用 emoji 代替。
 */

/* eslint-disable react-native/no-inline-styles --
   图标的每一段几何都随 size/color/strokeWidth 变化，无法预先写进 StyleSheet；
   这里的内联样式是计算结果，不是随手写的固定值。 */

import React from 'react';
import { StyleSheet, View } from 'react-native';

import { theme, type Theme } from './theme';
import { useStyles, useTheme } from './ThemeProvider';

export type IconName =
  | 'chevron-down'
  | 'chevron-up'
  | 'chevron-left'
  | 'chevron-right'
  | 'plus'
  | 'more'
  | 'close'
  | 'check'
  | 'arrow-up'
  | 'stop'
  | 'folder'
  | 'file'
  | 'server'
  | 'list'
  | 'dot'
  | 'shield'
  | 'sun'
  | 'sparkle'
  | 'user'
  | 'layers'
  | 'link'
  | 'download'
  | 'globe'
  | 'swap'
  | 'pencil'
  | 'logout'
  | 'archive'
  | 'trash';

export interface IconProps {
  name: IconName;
  /** 图标外框边长，默认 20 */
  size?: number;
  color?: string;
  /** 描边粗细；不传按 size 推算，小图标用细线 */
  strokeWidth?: number;
  /** 无障碍标签；纯装饰时不传 */
  label?: string;
  testID?: string;
}

/** 20 及以下用 1.5，更大的图标用 1.8，避免大图标显得毛糙。 */
export function defaultStroke(size: number): number {
  return size <= 20 ? 1.5 : 1.8;
}

/**
 * 斜角折线：chevron 与 check 都由两条边旋转得到。
 * 尺寸按内接正方形算，旋转后刚好填满 size 宽高。
 */
function Chevron({
  size,
  strokeWidth,
  color,
  rotate,
  testID,
}: {
  size: number;
  strokeWidth: number;
  color: string;
  rotate: string;
  testID?: string;
}): React.JSX.Element {
  const edge = size * 0.42;
  return (
    <View
      testID={testID}
      style={{
        width: edge,
        height: edge,
        borderRightWidth: strokeWidth,
        borderBottomWidth: strokeWidth,
        borderColor: color,
        transform: [{ rotate }],
      }}
    />
  );
}

/** 一条居中竖线或横线。 */
function Bar({
  length,
  thickness,
  color,
  vertical,
}: {
  length: number;
  thickness: number;
  color: string;
  vertical: boolean;
}): React.JSX.Element {
  return (
    <View
      style={{
        position: 'absolute',
        width: vertical ? thickness : length,
        height: vertical ? length : thickness,
        borderRadius: thickness / 2,
        backgroundColor: color,
      }}
    />
  );
}

export function Icon({
  name,
  size: designSize = 20,
  color = theme.color.text,
  strokeWidth,
  label,
  testID,
}: IconProps): React.JSX.Element {
  const styles = useStyles(makeStyles);
  /*
    传进来的 size 是「设计尺寸」，按当前显示比例换算成实际绘制尺寸。
    描边也跟着缩：只缩图形不缩线，小图标会显得比大图标粗一档。
  */
  const current = useTheme();
  const size = Math.max(1, Math.round(designSize * current.scale));
  const stroke =
    (strokeWidth ?? defaultStroke(designSize)) * current.scale;
  const box = { width: size, height: size, alignItems: 'center' as const, justifyContent: 'center' as const };

  const a11y =
    label === undefined
      ? {}
      : { accessible: true, accessibilityRole: 'image' as const, accessibilityLabel: label };

  const render = (): React.JSX.Element => {
    switch (name) {
      case 'chevron-down':
        // 右下两条边，顺时针 45 度后指向下
        return <Chevron size={size} strokeWidth={stroke} color={color} rotate="45deg" />;
      case 'chevron-up':
        return <Chevron size={size} strokeWidth={stroke} color={color} rotate="-135deg" />;
      case 'chevron-left':
        return <Chevron size={size} strokeWidth={stroke} color={color} rotate="135deg" />;
      case 'chevron-right':
        return <Chevron size={size} strokeWidth={stroke} color={color} rotate="-45deg" />;
      case 'plus': {
        const length = size * 0.56;
        return (
          <>
            <Bar length={length} thickness={stroke} color={color} vertical={false} />
            <Bar length={length} thickness={stroke} color={color} vertical />
          </>
        );
      }
      case 'more': {
        const dot = Math.max(2, size * 0.16);
        return (
          <View style={styles.moreRow}>
            {[0, 1, 2].map(index => (
              <View
                key={index}
                style={{
                  width: dot,
                  height: dot,
                  borderRadius: dot / 2,
                  backgroundColor: color,
                  marginLeft: index === 0 ? 0 : dot * 0.9,
                }}
              />
            ))}
          </View>
        );
      }
      case 'close': {
        /*
          两条斜线必须绕**同一个中心**交叉。

          它们原来作为兄弟节点排在纵向容器里：先上下错开 stroke 的高度，
          再各自绕自身中点旋转，于是画出来是一个错位的「X」——
          在弹层右上角的小按钮里看起来像只画了一半（真机截图确认）。
          改成绝对定位居中，两条线的中点重合，旋转后才是完整对角。
        */
        const length = size * 0.62;
        const line = {
          position: 'absolute' as const,
          width: length,
          height: stroke,
          top: (size - stroke) / 2,
          left: (size - length) / 2,
          borderRadius: stroke / 2,
          backgroundColor: color,
        };
        return (
          <>
            <View style={[line, { transform: [{ rotate: '45deg' }] }]} />
            <View style={[line, { transform: [{ rotate: '-45deg' }] }]} />
          </>
        );
      }
      case 'check': {
        /*
          对勾 = 两条 45° 线段在同一个顶点交汇。

          之前用 left/bottom 加各自不同的角度去「凑」形状，两条边不在同一顶点上，
          16px 下渲染出一个浅「⌄」而不是「✓」（真机放大 6 倍确认）。

          现在先定顶点坐标，再按中点摆放：RN 的 rotate 以视图中心为轴，
          中点不动，所以两条边的端点严格相接，换尺寸也不会错位。
        */
        const vertexX = size * 0.3;
        const vertexY = size * 0.72;
        const short = size * 0.26;
        const long = size * 0.46;
        // 45° 的横向投影：中点相对顶点偏 长度·cos45/2
        const halfShort = (short * Math.SQRT1_2) / 2;
        const halfLong = (long * Math.SQRT1_2) / 2;
        const bar = (
          length: number,
          centerX: number,
          centerY: number,
          rotate: string,
        ) => (
          <View
            style={{
              position: 'absolute',
              left: centerX - length / 2,
              top: centerY - stroke / 2,
              width: length,
              height: stroke,
              borderRadius: stroke / 2,
              backgroundColor: color,
              transform: [{ rotate }],
            }}
          />
        );
        return (
          <>
            {bar(short, vertexX - halfShort, vertexY - halfShort, '45deg')}
            {bar(long, vertexX + halfLong, vertexY - halfLong, '-45deg')}
          </>
        );
      }
      case 'arrow-up': {
        const shaft = size * 0.5;
        return (
          <>
            <Bar length={shaft} thickness={stroke} color={color} vertical />
            <View style={{ position: 'absolute', top: size * 0.26 }}>
              <Chevron size={size * 0.5} strokeWidth={stroke} color={color} rotate="-135deg" />
            </View>
          </>
        );
      }
      case 'stop': {
        const side = size * 0.42;
        return <View style={{ width: side, height: side, borderRadius: 2.5, backgroundColor: color }} />;
      }
      case 'folder': {
        // 文件夹：一个圆角矩形，左上角压一小片舌片
        const w = size * 0.74;
        const h = size * 0.56;
        return (
          <>
            <View
              style={{
                position: 'absolute',
                top: size * 0.24,
                width: w * 0.46,
                height: size * 0.14,
                borderTopLeftRadius: 2,
                borderTopRightRadius: 2,
                backgroundColor: color,
              }}
            />
            <View
              style={{
                position: 'absolute',
                top: size * 0.32,
                width: w,
                height: h,
                borderWidth: stroke,
                borderColor: color,
                borderRadius: 2.5,
              }}
            />
          </>
        );
      }
      case 'file': {
        const w = size * 0.56;
        const h = size * 0.72;
        return (
          <View
            style={{
              width: w,
              height: h,
              borderWidth: stroke,
              borderColor: color,
              borderRadius: 2.5,
            }}
          />
        );
      }
      case 'server': {
        // 两层圆角矩形 + 每层一个小点，是「机房机架」的最小可识别形状
        const w = size * 0.78;
        const h = size * 0.34;
        const dot = Math.max(1.5, size * 0.09);
        return (
          <>
            {[0, 1].map(index => (
              <View
                key={index}
                style={{
                  width: w,
                  height: h,
                  marginTop: index === 0 ? 0 : size * 0.08,
                  borderWidth: stroke,
                  borderColor: color,
                  borderRadius: 2.5,
                  flexDirection: 'row',
                  alignItems: 'center',
                  paddingLeft: w * 0.16,
                }}>
                <View
                  style={{ width: dot, height: dot, borderRadius: dot / 2, backgroundColor: color }}
                />
              </View>
            ))}
          </>
        );
      }
      case 'dot': {
        const dot = Math.max(6, size * 0.4);
        return <View style={{ width: dot, height: dot, borderRadius: dot / 2, backgroundColor: color }} />;
      }
      case 'shield': {
        /*
          盾牌 = 权限。用三条边拼出「上平下尖」的轮廓：
          上面一条横边 + 下面两条斜边在底部交汇。

          不画完整多边形的斜接角：RN 没有 stroke-linejoin，
          斜边接缝处在小尺寸下会露出缺口。用两条旋转的矩形叠在横边两端，
          视觉上是一条连续的描边。
        */
        const w = size * 0.72;
        const h = size * 0.84;
        const side = Math.hypot(w / 2, h * 0.58);
        const angle = (Math.atan2(w / 2, h * 0.58) * 180) / Math.PI;
        const bar = (length: number, translate: { x: number; y: number }, rotate: number) => (
          <View
            style={{
              position: 'absolute',
              width: length,
              height: stroke,
              borderRadius: stroke / 2,
              backgroundColor: color,
              transform: [{ translateX: translate.x }, { translateY: translate.y }, { rotate: `${rotate}deg` }],
            }}
          />
        );
        return (
          <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
            <View style={{ width: w, height: h, alignItems: 'center' }}>
              {/* 上横边 */}
              <View
                style={{
                  marginTop: h * 0.06,
                  width: w,
                  height: stroke,
                  borderRadius: stroke / 2,
                  backgroundColor: color,
                }}
              />
              {/* 左右两条斜边，在上横边两端向下收到底部中点 */}
              {bar(side, { x: -w * 0.25, y: h * 0.24 }, -angle)}
              {bar(side, { x: w * 0.25, y: h * 0.24 }, angle)}
            </View>
          </View>
        );
      }
      case 'list': {
        // 三条等长横线 + 左侧三个点，区别于「汉堡菜单」：点让它是列表而不是按钮
        const line = size * 0.46;
        const dot = Math.max(1.5, stroke * 1.2);
        return (
          <View style={{ width: size * 0.78 }}>
            {[0, 1, 2].map(index => (
              <View
                key={index}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  marginTop: index === 0 ? 0 : size * 0.19,
                }}>
                <View
                  style={{
                    width: dot,
                    height: dot,
                    borderRadius: dot / 2,
                    backgroundColor: color,
                    marginRight: size * 0.13,
                  }}
                />
                <View
                  style={{
                    width: line,
                    height: stroke,
                    borderRadius: stroke / 2,
                    backgroundColor: color,
                  }}
                />
              </View>
            ))}
          </View>
        );
      }
      /*
        设置页的分组图标（原型 10）。
        这一组都是把原型的 svg 折线改写成 View 几何：
        只用矩形 + 圆角 + 旋转，保持零依赖，小尺寸下也不糊。
      */
      case 'sun': {
        // 中心圆 + 八条放射线：外观与主题最直观的记法
        const core = size * 0.22;
        const inner = size * 0.26;
        const ray = size * 0.14;
        return (
          <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
            <View
              style={{
                width: core * 2,
                height: core * 2,
                borderRadius: core,
                borderWidth: stroke,
                borderColor: color,
              }}
            />
            {[0, 45, 90, 135, 180, 225, 270, 315].map(deg => (
              <View
                key={deg}
                style={{
                  position: 'absolute',
                  width: ray,
                  height: stroke,
                  borderRadius: stroke / 2,
                  backgroundColor: color,
                  // 先转坐标系再沿 x 轴外移，射线就落在各自方向上
                  transform: [{ rotate: `${deg}deg` }, { translateX: inner + ray / 2 }],
                }}
              />
            ))}
          </View>
        );
      }
      case 'sparkle': {
        /*
          四角星。

          两条交叉细线在 14px 下会读成「叉」（实测），所以改用空心菱形轮廓：
          正方形转 45° 后四个角正好是星的四个尖，中间留白。
          比「细线交叉 + 中心点」更接近原型那个 sparkle 的空心形态。
        */
        const diamond = size * 0.56;
        return (
          <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
            <View
              style={{
                width: diamond,
                height: diamond,
                borderWidth: stroke,
                borderColor: color,
                borderRadius: 1.5,
                transform: [{ rotate: '45deg' }],
              }}
            />
          </View>
        );
      }
      case 'user': {
        // 头（圆环）+ 肩（上圆下平的拱形）
        const head = size * 0.28;
        const shoulderW = size * 0.62;
        const shoulderH = size * 0.3;
        return (
          <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
            <View
              style={{
                width: head,
                height: head,
                borderRadius: head / 2,
                borderWidth: stroke,
                borderColor: color,
              }}
            />
            <View
              style={{
                marginTop: size * 0.07,
                width: shoulderW,
                height: shoulderH,
                borderWidth: stroke,
                borderBottomWidth: 0,
                borderColor: color,
                borderTopLeftRadius: shoulderW / 2,
                borderTopRightRadius: shoulderW / 2,
              }}
            />
          </View>
        );
      }
      case 'layers': {
        // 三条左对齐、宽度递减的圆角条：表示「技能 + 规则」这类清单
        const lineH = size * 0.15;
        return (
          <View style={{ alignItems: 'flex-start', gap: size * 0.09 }}>
            {[0.78, 0.58, 0.4].map((ratio, index) => (
              <View
                key={ratio}
                style={{
                  width: size * ratio,
                  height: lineH,
                  borderRadius: lineH / 2,
                  backgroundColor: color,
                  opacity: index === 0 ? 1 : 0.6,
                }}
              />
            ))}
          </View>
        );
      }
      case 'link': {
        /*
          三笔横线：上排左右各一段短横，下排一段长横（原型 4 的连接列表记法）。

          行距要够（0.2*size 以上）、短横要够长（0.26*size 以上）：
          14px 下再短一点，上排两段就会粘成一条，整个图形退化成「两笔」。
        */
        const row = (top: number, left: number, width: number) => (
          <View
            key={`${top}-${left}`}
            style={{
              position: 'absolute',
              top,
              left,
              width,
              height: stroke,
              borderRadius: stroke / 2,
              backgroundColor: color,
            }}
          />
        );
        return (
          <View style={{ width: size, height: size }}>
            {row(size * 0.26, size * 0.1, size * 0.26)}
            {row(size * 0.26, size * 0.64, size * 0.26)}
            {row(size * 0.62, size * 0.1, size * 0.8)}
          </View>
        );
      }
      case 'download': {
        // 竖线 + 箭头 + 下方托盘（左右下三条边）
        const stem = size * 0.34;
        const tip = size * 0.16;
        return (
          <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
            <View
              style={{ width: stroke, height: stem, borderRadius: stroke / 2, backgroundColor: color }}
            />
            <View
              style={{
                position: 'absolute',
                marginTop: stem - tip * 0.4,
                width: tip,
                height: stroke,
                borderRadius: stroke / 2,
                backgroundColor: color,
                transform: [{ rotate: '45deg' }],
              }}
            />
            <View
              style={{
                position: 'absolute',
                marginTop: stem - tip * 0.4,
                width: tip,
                height: stroke,
                borderRadius: stroke / 2,
                backgroundColor: color,
                transform: [{ rotate: '-45deg' }],
              }}
            />
            <View
              style={{
                position: 'absolute',
                bottom: size * 0.12,
                width: size * 0.64,
                height: size * 0.22,
                borderWidth: stroke,
                borderTopWidth: 0,
                borderColor: color,
                borderBottomLeftRadius: 3,
                borderBottomRightRadius: 3,
              }}
            />
          </View>
        );
      }
      case 'globe': {
        // 圆环 + 经纬两条线：语言选择
        const d = size * 0.74;
        return (
          <View
            style={{
              width: d,
              height: d,
              borderRadius: d / 2,
              borderWidth: stroke,
              borderColor: color,
              alignItems: 'center',
              justifyContent: 'center',
            }}>
            <View
              style={{ position: 'absolute', width: stroke, height: d - stroke * 2, backgroundColor: color }}
            />
            <View
              style={{ position: 'absolute', width: d - stroke * 2, height: stroke, backgroundColor: color }}
            />
          </View>
        );
      }
      case 'pencil': {
        /*
          铅笔：一支 45° 的笔身 + 左下角露出的笔尖。

          笔身用「细长条 + 描边」而不是实心块：实心在小尺寸下会糊成一枚方块，
          描边能留出笔的中心线。笔尖是一个旋转 45° 的小实心块，
          比手拼三条边更稳，小尺寸下也不会散成几段。
        */
        const bodyW = size * 0.26;
        const bodyH = size * 0.52;
        return (
          <View
            style={{
              width: size,
              height: size,
              alignItems: 'center',
              justifyContent: 'center',
            }}>
            <View
              style={{
                width: bodyW,
                height: bodyH,
                borderWidth: stroke,
                borderColor: color,
                borderRadius: stroke,
                // 笔身从右上斜到左下，与原型里编辑图标同一个角度
                transform: [{ rotate: '-45deg' }],
              }}
            />
            <View
              style={{
                position: 'absolute',
                bottom: size * 0.1,
                left: size * 0.12,
                width: stroke * 2.2,
                height: stroke * 2.2,
                borderRadius: 1,
                backgroundColor: color,
                transform: [{ rotate: '-45deg' }],
              }}
            />
          </View>
        );
      }
      case 'swap': {
        /*
          上下两条反向箭头：右向在上、左向在下。
          箭头尖复用 Chevron（同一个几何在别处已经验证过），
          自己拼 borderWidth 的三角在小尺寸下会串成一条粗横线。
        */
        const barW = size * 0.4;
        const chev = size * 0.3;
        const line = (
          <View
            style={{
              width: barW,
              height: stroke,
              borderRadius: stroke / 2,
              backgroundColor: color,
            }}
          />
        );
        return (
          <View
            style={{
              width: size,
              height: size,
              alignItems: 'center',
              justifyContent: 'center',
              gap: size * 0.16,
            }}>
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              {line}
              <Chevron size={chev} strokeWidth={stroke} color={color} rotate="-45deg" />
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <Chevron size={chev} strokeWidth={stroke} color={color} rotate="135deg" />
              {line}
            </View>
          </View>
        );
      }
      case 'logout': {
        // 右侧开口的门 + 穿出去的箭头：退出登录
        const doorW = size * 0.32;
        const doorH = size * 0.64;
        const barW = size * 0.22;
        return (
          <View
            style={{
              width: size,
              height: size,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
            }}>
            <View
              style={{
                width: doorW,
                height: doorH,
                borderWidth: stroke,
                borderRightWidth: 0,
                borderColor: color,
                borderTopLeftRadius: 3,
                borderBottomLeftRadius: 3,
              }}
            />
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <View
                style={{
                  width: barW,
                  height: stroke,
                  borderRadius: stroke / 2,
                  backgroundColor: color,
                }}
              />
              <Chevron size={size * 0.32} strokeWidth={stroke} color={color} rotate="-45deg" />
            </View>
          </View>
        );
      }
      case 'archive': {
        /*
          归档 = 一个带盖的盒子：上面一条盖子，下面一个开口向上的框。
          与「删除」的垃圾桶区分开：垃圾桶有提手和两条竖纹，这里是扁平的方盒。
        */
        const lidW = size * 0.78;
        const lidH = size * 0.16;
        const boxW = size * 0.7;
        const boxH = size * 0.46;
        return (
          <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
            <View
              style={{
                width: lidW,
                height: lidH,
                borderRadius: stroke,
                borderWidth: stroke,
                borderColor: color,
              }}
            />
            <View
              style={{
                marginTop: size * 0.06,
                width: boxW,
                height: boxH,
                borderWidth: stroke,
                borderTopWidth: 0,
                borderColor: color,
                borderBottomLeftRadius: 2.5,
                borderBottomRightRadius: 2.5,
                alignItems: 'center',
                justifyContent: 'center',
              }}>
              {/* 盒身中央一道短横：归档盒的「插口」，小尺寸下再窄一点才不会糊成实心 */}
              <View
                style={{
                  width: boxW * 0.3,
                  height: stroke,
                  borderRadius: stroke / 2,
                  backgroundColor: color,
                }}
              />
            </View>
          </View>
        );
      }
      case 'trash': {
        /*
          垃圾桶：上横线（桶口）+ 提手 + 两侧略收的桶身。
          桶身用下窄的梯形做不出来（RN 没有 skew），改用矩形 + 底部圆角，
          小尺寸下形状仍然读得出是「桶」而不是「方块」。
        */
        const rimW = size * 0.74;
        const bodyW = size * 0.62;
        const bodyH = size * 0.5;
        const handleW = rimW * 0.34;
        return (
          <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
            {/* 提手 */}
            <View
              style={{
                width: handleW,
                height: size * 0.12,
                borderTopLeftRadius: 2,
                borderTopRightRadius: 2,
                borderWidth: stroke,
                borderBottomWidth: 0,
                borderColor: color,
              }}
            />
            {/* 桶口横线 */}
            <View
              style={{
                width: rimW,
                height: stroke,
                borderRadius: stroke / 2,
                backgroundColor: color,
                marginTop: -stroke,
              }}
            />
            {/* 桶身 */}
            <View
              style={{
                marginTop: size * 0.07,
                width: bodyW,
                height: bodyH,
                borderWidth: stroke,
                borderTopWidth: 0,
                borderColor: color,
                borderBottomLeftRadius: 3,
                borderBottomRightRadius: 3,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: bodyW * 0.22,
              }}>
              {/*
                两条竖纹：没有它们，小尺寸下的桶身只是一个开口的方框，
                看起来像杯子（真机实测）。竖纹是「垃圾桶」最省笔墨的识别特征。
              */}
              {[0, 1].map(index => (
                <View
                  key={index}
                  style={{
                    width: stroke,
                    height: bodyH * 0.48,
                    borderRadius: stroke / 2,
                    backgroundColor: color,
                  }}
                />
              ))}
            </View>
          </View>
        );
      }
      default:
        return <View />;    }
  };

  return (
    <View testID={testID ?? `icon-${name}`} style={box} {...a11y}>
      {render()}
    </View>
  );
}

const makeStyles = (_theme: Theme) => StyleSheet.create({
  moreRow: { flexDirection: 'row', alignItems: 'center' },
});

export default Icon;
