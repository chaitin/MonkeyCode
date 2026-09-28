import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createMentionSearch, type MentionSearchState } from '../src/features/sessions/mention-search.ts'

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const result = (query: string) => ({ entries: [{ path: query + '.ts', kind: 'file' as const }], indexed: 1, truncated: false })

test('mention search debounces keystrokes, serves repeats from cache, and drops stale responses', async () => {
  const calls: string[] = []
  const states: MentionSearchState[] = []
  const search = createMentionSearch(async (query) => {
    calls.push(query)
    await wait(20)
    return result(query)
  }, (state) => states.push(state), 10)
  search.request('a')
  search.request('ab')
  assert.deepEqual(states.map((state) => [state.query, state.loading]), [['a', true], ['ab', true]])
  await wait(60)
  assert.deepEqual(calls, ['ab'], 'only the settled query is sent')
  assert.equal(states.at(-1)?.result?.entries[0]?.path, 'ab.ts')
  search.request('a')
  await wait(15)
  search.request('ab')
  assert.equal(states.at(-1)?.query, 'ab')
  assert.equal(states.at(-1)?.loading, false, 'cached queries answer immediately')
  await wait(60)
  assert.deepEqual(calls, ['ab', 'a'])
  assert.equal(states.at(-1)?.query, 'ab', 'the late answer for a is dropped')
  search.request('abc')
  assert.equal(states.at(-1)?.loading, true)
  assert.equal(states.at(-1)?.result?.entries[0]?.path, 'ab.ts', 'the previous result stays visible while loading')
  search.cancel()
  await wait(60)
  assert.deepEqual(calls, ['ab', 'a'], 'cancel stops the pending request')
  search.request('ab')
  await wait(60)
  assert.deepEqual(calls, ['ab', 'a', 'ab'], 'cancel also clears the cache so a reopened menu sees fresh files')
})

test('failures keep the last result and retry re-runs the query', async () => {
  let failing = true
  const states: MentionSearchState[] = []
  const search = createMentionSearch(async (query) => {
    if (failing) throw new Error('offline')
    return result(query)
  }, (state) => states.push(state), 0)
  search.request('a')
  await wait(10)
  assert.equal((states.at(-1)?.error as Error).message, 'offline')
  assert.equal(states.at(-1)?.result, null)
  failing = false
  search.retry()
  await wait(10)
  assert.equal(states.at(-1)?.error, null)
  assert.equal(states.at(-1)?.result?.entries[0]?.path, 'a.ts')
})
