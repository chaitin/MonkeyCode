type Scope = { accountId: string; serverUrl: string }
type Ledger = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export function manualRunKey(scope: Scope, plan: string): string {
  return 'monkeyai.schedule.pending.v1:' + JSON.stringify([scope.serverUrl, scope.accountId, plan])
}

export class ManualRunStorageError extends Error {}

// 只有明确受理或拒绝才清除标识；运行记录是否出现在最近 100 条中不影响重试。
export async function submitManualRun<T>(storage: Ledger, key: string, submit: (id: string) => Promise<T>) {
  let previous: string | null, id: string
  try {
    previous = storage.getItem(key)
    id = previous ?? crypto.randomUUID()
    if (!previous) storage.setItem(key, id)
  } catch { throw new ManualRunStorageError() }
  const clear = () => {
    try { if (storage.getItem(key) === id) storage.removeItem(key) } catch { throw new ManualRunStorageError() }
  }
  let receipt: T
  try {
    receipt = await submit(id)
  } catch (e) {
    if ((e as { data?: { reason?: string } } | null)?.data?.reason === 'schedule_conflict') clear()
    throw e
  }
  clear()
  return { retry: previous !== null, receipt }
}
