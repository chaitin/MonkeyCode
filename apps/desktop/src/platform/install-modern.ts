/**
 * [INPUT]: 依赖现代平台、设计进程产物路径与平台安装接口。
 * [OUTPUT]: 在模块求值时安装现代平台。
 * [POS]: 现代主进程的首个副作用依赖；先安装，再求值主进程业务。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import designProviderEntry from '@monkeyai/design-provider?modulePath'
import { installDesktopPlatform } from './index'
import { modernPlatform } from './modern'

installDesktopPlatform({ ...modernPlatform, designProviderEntry })
