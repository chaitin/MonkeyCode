// 宿主能力的唯一入口。前端其他代码不直接碰 window.monkeyai。
import { getHost } from '@monkeyai/host-bridge'

export const host = getHost()
