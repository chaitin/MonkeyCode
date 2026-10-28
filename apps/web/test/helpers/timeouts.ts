/**
 * [INPUT]: 无外部依赖。
 * [OUTPUT]: 提供源码加载与隔离 DOM 用例共用的挂起保护时长 UI_TEST_TIMEOUT。
 * [POS]: test/helpers 的超时约定；只防止用例死等，不作性能断言。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

// 这类用例按 CommonJS 即时编译整棵组件树，本机约 1 秒。Windows runner 与 win7 打包 job 共用一台机器，
// CPU 被抢占时同一用例实测 15–33 秒，同步编译还会推迟计时器。这里只兜底真正挂死，取宽值，
// 不把机器负载误报成功能回归；真正的等待条件由各用例自己的轮询期限约束。
export const UI_TEST_TIMEOUT = 60_000
