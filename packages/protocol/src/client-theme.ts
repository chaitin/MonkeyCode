/**
 * [INPUT]: 客户端已有的颜色角色，不依赖 CSS 或原生渲染器。
 * [OUTPUT]: 服务端皮肤 v1 的类型与可跨语言校验的 JSON Schema。
 * [POS]: 公开品牌响应中可选 theme 字段的契约；不包含网络或偏好逻辑。
 * [PROTOCOL]: 变更时同步导出契约并检查 docs/CLIENT-THEME.md。
 */
const color = (description: string, alpha = false) => ({
  description,
  type: 'string',
  pattern: alpha ? '^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$' : '^#[0-9A-Fa-f]{6}$',
})

const roles = {
  background: color('页面底色'),
  foreground: color('页面正文'),
  card: color('卡片底色'),
  card_foreground: color('卡片文字'),
  popover: color('菜单与弹层底色'),
  popover_foreground: color('菜单与弹层文字'),
  primary: color('主操作填充，不用作链接文字'),
  primary_foreground: color('主操作文字与图标'),
  primary_hover: color('主操作悬停或按下时的填充，沿用主操作文字色'),
  primary_text: color('页面上的主色文字、链接'),
  secondary: color('次要控件底色'),
  secondary_foreground: color('次要控件文字'),
  muted: color('弱化区域底色'),
  muted_foreground: color('次要说明文字', true),
  highlight: color('普通列表项交互高亮底色，不是品牌主色'),
  highlight_foreground: color('普通高亮项文字'),
  border: color('通用边线', true),
  input_border: color('输入控件边线，不是输入框底色', true),
  floating_border: color('浮层边线', true),
  focus_ring: color('键盘焦点环'),
  sidebar: color('导航侧栏底色'),
  sidebar_foreground: color('侧栏文字'),
  sidebar_primary: color('侧栏主操作填充'),
  sidebar_primary_foreground: color('侧栏主操作文字'),
  sidebar_highlight: color('侧栏交互高亮底色'),
  sidebar_highlight_foreground: color('侧栏高亮项文字'),
  sidebar_border: color('侧栏分隔线', true),
  sidebar_focus_ring: color('侧栏键盘焦点环'),
  user_bubble: color('用户消息气泡底色'),
  user_bubble_foreground: color('用户消息文字'),
  chat_prose_color: color('助手回复正文', true),
  chat_emphasis_color: color('回复中的强调文字', true),
  chat_process_color: color('执行过程文字', true),
  destructive: color('危险操作或错误状态'),
  success: color('成功或在线状态'),
  warning: color('警告状态'),
  info: color('一般信息状态'),
  chart_1: color('图表第一序列'),
  chart_2: color('图表第二序列'),
  chart_3: color('图表第三序列'),
  chart_4: color('图表第四序列'),
  chart_5: color('图表第五序列'),
}

export type ClientThemePalette = Record<keyof typeof roles, string>
export interface ClientTheme {
  schema_version: 1
  id: string
  revision: number
  light: ClientThemePalette
  dark: ClientThemePalette
}

export const CLIENT_THEME_SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  title: '客户端主题配色 v1',
  type: 'object',
  additionalProperties: false,
  required: ['schema_version', 'id', 'revision', 'light', 'dark'],
  properties: {
    schema_version: { const: 1 },
    id: { type: 'string', minLength: 1, maxLength: 64, pattern: '^[a-z0-9][a-z0-9_-]*$' },
    revision: { type: 'integer', minimum: 1, maximum: 2147483647 },
    light: { $ref: '#/definitions/palette' },
    dark: { $ref: '#/definitions/palette' },
  },
  definitions: {
    palette: { type: 'object', additionalProperties: false, required: Object.keys(roles), properties: roles },
  },
} as const
