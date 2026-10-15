/**
 * [INPUT]: 依赖 Win7 平台实现与共享安装接口。
 * [OUTPUT]: 安装一次 Win7 平台。
 * [POS]: 兼容层之后、共享业务之前执行；不加载现代平台。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { installDesktopPlatform } from '../../../desktop/src/platform'
import { platform } from './platform'

installDesktopPlatform(platform)
