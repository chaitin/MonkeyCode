/**
 * [INPUT]: 依赖 IndexedDB 的严格提交事务和调用方指定的数据库与错误码。
 * [OUTPUT]: 读取、写入和删除记录。查找与新增共用写事务，优先精确匹配，其次返回调用方指定的恢复记录。
 * [POS]: 执行操作、上传与云电脑请求共用的本机持久化机制；领域校验留在各自存储模块。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export class RecordDatabase {
  private database: Promise<IDBDatabase> | null = null
  constructor(private readonly name: string, private readonly store: string, private readonly unavailable: string) {}

  private open(): Promise<IDBDatabase> {
    if (!this.database) {
      this.database = new Promise<IDBDatabase>((resolve, reject) => {
        if (typeof indexedDB === 'undefined') { reject(new Error(this.unavailable)); return }
        let failed = false
        const fail = (error: unknown) => { failed = true; reject(error) }
        const request = indexedDB.open(this.name, 1)
        request.onupgradeneeded = () => { request.result.createObjectStore(this.store, { keyPath: 'key' }) }
        request.onerror = () => fail(request.error ?? new Error(this.unavailable))
        request.onblocked = () => fail(new Error(this.unavailable))
        request.onsuccess = () => {
          const db = request.result
          if (failed) { db.close(); return }
          db.onversionchange = () => { db.close(); this.database = null }
          resolve(db)
        }
      }).catch(error => { this.database = null; throw error })
    }
    return this.database
  }

  async list(): Promise<unknown[]> {
    const db = await this.open()
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(this.store, 'readonly')
      const request = transaction.objectStore(this.store).getAll()
      transaction.onabort = () => reject(transaction.error ?? new Error(this.unavailable))
      transaction.onerror = () => reject(transaction.error ?? new Error(this.unavailable))
      transaction.oncomplete = () => resolve(request.result as unknown[])
    })
  }

  private async write(run: (store: IDBObjectStore) => void): Promise<void> {
    const db = await this.open()
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(this.store, 'readwrite', { durability: 'strict' })
      transaction.oncomplete = () => resolve()
      transaction.onabort = () => reject(transaction.error ?? new Error(this.unavailable))
      transaction.onerror = () => reject(transaction.error ?? new Error(this.unavailable))
      try { run(transaction.objectStore(this.store)) } catch (error) { transaction.abort(); reject(error) }
    })
  }
  async findOrPut<T>(value: T, matches: (row: unknown) => row is T, fallback?: (row: unknown) => row is T): Promise<T> {
    let result = value
    await this.write(store => {
      const request = store.getAll()
      request.onsuccess = () => {
        const rows = request.result as unknown[]
        const existing = rows.find(matches) ?? (fallback && rows.find(fallback))
        if (existing !== undefined) result = existing
        else store.add(value)
      }
    })
    return result
  }

  put(value: unknown): Promise<void> { return this.write(store => { store.put(value) }) }
  remove(key: string): Promise<void> { return this.write(store => { store.delete(key) }) }
}
