// 专家画像还没有接管理端下发，先用占位数据撑布局。会话列表和消息流已由 store.ts 走 ACP。
export const MOCK_EXPERTS = [
  { id: 'general', name: '通用助理', description: '日常办公、文档、邮件' },
  { id: 'analyst', name: '数据分析', description: 'Excel、报表、图表' },
  { id: 'procurement', name: '采购', description: '比价、供应商、合同' },
]
