// 工具调用在界面上的投影：会话流、审批卡片、工作区文件视图共用，和 store 无关。
export interface ToolCallView {
  id: string
  title: string
  name?: string
  kind?: string
  status: 'pending' | 'in_progress' | 'completed' | 'failed'
  input?: unknown
  /** 可能只是前若干字符；完整长度见 outputLength，全文按需经运行时读取 */
  output?: string
  outputTruncated?: boolean
  outputLength?: number
  /** 引擎给这一批工具的展示小结；执行过程的标题取段内最新的那句 */
  summary?: string
}
