/**
 * [INPUT]: 接收页面传入的产品名称插值。
 * [OUTPUT]: 提供品牌展示的中英文文案。
 * [POS]: shell 命名空间的 branding 分组；名称由服务器提供。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// 中文和产品名之间不留空格：默认名「百智办公」是中文；服务器下发英文名时也按中文排版紧挨着写
export const brandingZh = { signIn: '登录{{productName}}', team: '团队名称' } as const
export const brandingEn = { signIn: 'Sign in to {{productName}}', team: 'Team name' } as const
