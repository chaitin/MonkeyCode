/**
 * [INPUT]: 按顺序依赖现代平台安装模块与主进程装配模块。
 * [OUTPUT]: 生成 out/main/index.js 的现代桌面入口。
 * [POS]: 先执行平台安装的副作用，再执行业务模块；业务入口不选择平台。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import './platform/install-modern'
import './main/index'
