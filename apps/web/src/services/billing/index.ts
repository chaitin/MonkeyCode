/**
 * [INPUT]: 依赖积分协议与控制端账号请求入口。
 * [OUTPUT]: 提供积分概览和消费记录查询。
 * [POS]: 账号业务；查询不依赖当前设备工作台是否在线。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { MONKEYAI_METHODS as M, type BillingOverview, type BillingResult, type CreditEntriesPage, type CreditEntriesQuery } from '@monkeyai/protocol'
import { requestAccount } from '@/services/account'

export async function getBillingOverview(refresh = false): Promise<BillingResult<BillingOverview>> {
  return requestAccount(M.billingAccount.name, { refresh })
}

export async function getCreditEntries(query: CreditEntriesQuery): Promise<BillingResult<CreditEntriesPage>> {
  return requestAccount(M.billingEntries.name, query)
}
