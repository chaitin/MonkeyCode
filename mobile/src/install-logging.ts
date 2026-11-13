/**
 * [INPUT]: 依赖 src/log 的安装入口。
 * [OUTPUT]: 在 JS 入口最早时机装上运行日志。
 * [POS]: index.js 的初始化步骤；必须早于业务模块，才能记到启动阶段。
 * [PROTOCOL]: 只装监听，不主动打事件；启动事件由 App 与原生各自负责。
 */

import { installAppLogging } from './log';

installAppLogging();
