/**
 * [INPUT]: 无运行时依赖；由中英文资源聚合文件读取。
 * [OUTPUT]: 提供 billingZh 与 billingEn，覆盖积分概览、消费与退款、记录数量和失败提示。
 * [POS]: 积分界面的双语文案；字段说明与操作反馈共用 billing 命名空间。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export const billingZh = {
  balance: '积分余额', quota: '本周期额度', overview: '积分概览',
  explain: '{{label}}说明', balanceHint: '当前周期账户的积分余额。点击数值可查看和复制精确余额。', details: '详情',
  exactBalance: '精确积分余额', viewExactBalance: '余额 {{value}} 积分，查看精确值', copyBalance: '复制精确余额', balanceCopied: '精确余额已复制',
  periodEnds: '本周期截止 {{date}}', updatedAt: '更新于 {{date}}', stale: '数据暂未更新',
  refresh: '刷新', retry: '重试', signIn: '重新登录', loading: '正在读取积分信息…', connecting: '正在连接运行时…',
  entries: '消费记录', entriesHint: '包含消费与退款，不含额度发放、周期重置和人工调整。', recordsUpdated: '刷新查看最新记录',
  period: '时间范围', periods: { today: '今天', '7d': '近 7 天', '30d': '近 30 天', all: '全部时间', custom: '自定义日期' },
  from: '开始日期', until: '结束日期（含当天）', item: '消费项目', search: '按消费项目名称搜索', time: '时间', occurredAt: '发生时间', category: '类型',
  categories: { all: '全部类型', model: '模型', tool: '工具', image: '图片', environment: '云电脑', other: '其他' },
  entryType: '记录类型', entryTypes: { all: '消费与退款', charge: '消费', refund: '退款' }, delta: '积分变动',
  entryLabel: '{{name}}，积分变动 {{delta}}，查看详情', balanceAfter: '变动后余额', balanceAfterHint: '此记录所属周期账户的余额，可能与当前余额不同。',
  mode: '计费方式', modes: { local: '团队积分计费', remote: '百智云计费' }, transaction: '交易编号', copyTransaction: '复制交易编号', copied: '交易编号已复制', copyFailed: '复制失败，请重试',
  empty: '这段时间暂无匹配的消费记录', clearFilters: '清除筛选', total: '共 {{count, number}} 条', previous: '上一页', next: '下一页',
  status: {
    disabled: '当前服务器未启用计费，仍可查看历史消费记录。',
    insufficient: '余额不足，付费调用可能受限。可查看消费记录或联系管理员了解额度安排。',
    low: '积分余额较低，可查看消费记录了解近期使用情况。',
  },
  errors: {
    entriesUnsupported: '当前服务器暂不支持查看消费记录。',
    unsupported: '当前服务器暂不提供积分信息。', unauthorized: '登录已失效，请重新登录后查看积分。', forbidden: '当前账号无权查看此积分信息。',
    unavailable: '暂时无法获取积分信息，请稍后重试。', invalid_response: '服务器返回的积分数据无效，请稍后重试。',
    invalid_dates: '请选择有效的开始和结束日期，结束日期不能早于开始日期。', search_too_long: '搜索内容过长，请缩短后重试。',
  },
}

export const billingEn = {
  balance: 'Credit balance', quota: 'Credits allocated this period', overview: 'Credit overview',
  explain: 'About {{label}}', balanceHint: 'Your credit balance for this period. Select the amount to see or copy the full value.', details: 'Details',
  exactBalance: 'Exact credit balance', viewExactBalance: 'Credit balance: {{value}}. View exact balance', copyBalance: 'Copy exact balance', balanceCopied: 'Exact balance copied',
  periodEnds: 'Current period ends {{date}}', updatedAt: 'Updated {{date}}', stale: 'Not up to date',
  refresh: 'Refresh', retry: 'Retry', signIn: 'Sign in again', loading: 'Loading credit information…', connecting: 'Connecting to runtime…',
  entries: 'Credit history', entriesHint: 'Includes charges and refunds. Allowance grants, resets, and manual adjustments are excluded.', recordsUpdated: 'Refresh credit history',
  period: 'Date range', periods: { today: 'Today', '7d': 'Last 7 days', '30d': 'Last 30 days', all: 'All time', custom: 'Custom dates' },
  from: 'Start date', until: 'End date (inclusive)', item: 'Item', search: 'Search by item name', time: 'Time', occurredAt: 'Occurred at', category: 'Category',
  categories: { all: 'All categories', model: 'Model', tool: 'Tool', image: 'Image', environment: 'Cloud computer', other: 'Other' },
  entryType: 'Record type', entryTypes: { all: 'Charges and refunds', charge: 'Charge', refund: 'Refund' }, delta: 'Credit change',
  entryLabel: '{{name}}, credit change {{delta}}, view details', balanceAfter: 'Balance after transaction', balanceAfterHint: 'Balance for that billing period immediately after this transaction. It may differ from your current balance.',
  mode: 'Billing method', modes: { local: 'Team credits', remote: 'Baizhi Cloud billing' }, transaction: 'Transaction ID', copyTransaction: 'Copy transaction ID', copied: 'Transaction ID copied', copyFailed: 'Could not copy. Please try again.',
  empty: 'No matching transactions for this period', clearFilters: 'Clear filters', total_one: '{{count, number}} transaction', total_other: '{{count, number}} transactions', previous: 'Previous page', next: 'Next page',
  status: {
    disabled: 'Billing is disabled on this server. You can still view past transactions.',
    insufficient: 'You have no credits left. Access to paid features may be limited. Check your credit history or ask your administrator about your allowance.',
    low: 'Your credit balance is low. Check your credit history for recent charges.',
  },
  errors: {
    entriesUnsupported: 'Credit history is not yet available on this server.',
    unsupported: 'Credit information is not available on this server.', unauthorized: 'Your sign-in has expired. Sign in again to view credits.', forbidden: 'This account cannot access the requested credit information.',
    unavailable: 'Credit information is temporarily unavailable. Please try again.', invalid_response: 'The server returned invalid credit data. Please try again later.',
    invalid_dates: 'Choose valid dates. The end date must not be before the start date.', search_too_long: 'Your search is too long. Please shorten it.',
  },
}
