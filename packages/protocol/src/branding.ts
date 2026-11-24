/** 公开品牌接口用内置名称表示「未配置」。只比较同一字段，不改变客户名称的大小写。 */
export function customBrandName(field: 'productName' | 'workspaceName', value: string): string {
  const name = value.trim()
  const key = name.toLowerCase()
  const builtin = field === 'productName' ? key === 'monkeyai' || key === '百智办公' : key === 'monkey ai'
  return builtin ? '' : name
}
