// M1 占位数据。M2 换成运行时经 ACP 给的会话列表。
export type SessionStatus = 'created' | 'running' | 'idle' | 'interrupted' | 'error'

export interface SessionSummary {
  id: string
  title: string
  status: SessionStatus
  expert: string
  updatedAt: string
}

export const MOCK_SESSIONS: SessionSummary[] = [
  { id: 'demo-1', title: '整理上季度销售数据并生成周报', status: 'running', expert: '数据分析', updatedAt: '刚刚' },
  { id: 'demo-2', title: '把会议纪要转成待办并同步到飞书', status: 'idle', expert: '办公助理', updatedAt: '10 分钟前' },
  { id: 'demo-3', title: '对比三家供应商报价', status: 'idle', expert: '采购', updatedAt: '昨天' },
  { id: 'demo-4', title: '合同风险条款初筛', status: 'interrupted', expert: '法务', updatedAt: '3 天前' },
]

export const MOCK_EXPERTS = [
  { id: 'general', name: '通用助理', description: '日常办公、文档、邮件' },
  { id: 'analyst', name: '数据分析', description: 'Excel、报表、图表' },
  { id: 'procurement', name: '采购', description: '比价、供应商、合同' },
]
