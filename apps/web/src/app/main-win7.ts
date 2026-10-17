/**
 * [INPUT]: 按顺序依赖浏览器兼容层与共享应用入口。
 * [OUTPUT]: 启动 Chromium 108 前端。
 * [POS]: Win7 构建入口；业务和状态装配继续复用 main.tsx。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import './legacy'
import './main'
