import { MONKEYAI_METHODS as M, type BillingOverview, type BillingResult, type CreditEntriesPage, type CreditEntriesQuery } from '@monkeyai/protocol'
import { connect } from '@/services/acp'

export async function getBillingOverview(refresh = false): Promise<BillingResult<BillingOverview>> {
  const client = await connect()
  return client.request(M.billingAccount.name, { refresh })
}

export async function getCreditEntries(query: CreditEntriesQuery): Promise<BillingResult<CreditEntriesPage>> {
  const client = await connect()
  return client.request(M.billingEntries.name, query)
}
