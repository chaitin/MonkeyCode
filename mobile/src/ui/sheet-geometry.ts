/**
 * [INPUT]: 无运行时依赖。
 * [OUTPUT]: iOS 原生 formSheet 顶部为系统拖拽条预留的 16pt。
 * [POS]: 路由配置与弹层内容共享的几何常量，避免两处各写一个 16。
 * [PROTOCOL]: 改这里必须同时检查 RouteNavigator 的 contentStyle 和
 *            SheetContent 的可用高度；只改一处会让面板重新高过 sheet。
 */

export const NATIVE_SHEET_TOP_INSET = 16;
