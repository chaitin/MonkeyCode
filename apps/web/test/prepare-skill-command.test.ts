/**
 * [INPUT]: 依赖真实的 usePrepareSkillCommand 与技能库投影，设置仓库和翻译用替身。
 * [OUTPUT]: 验证 `/` 选中未启用、未下载技能时的启用目标、按需下载、命令名读取与失败提示。
 * [POS]: composer 斜杠技能准备的回归；输入框的等待与补全由 composer.test.ts 覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

const team = (id: string, extra: Record<string, unknown> = {}) => ({ id, resourceId: 'skill/server/' + id, name: 'Team ' + id, description: '', required: false, version: '1', updated_at: '', ready: false, tags: [], ...extra })

function fixture(afterDownload: Record<string, unknown> = { command_name: 'notes', invokable: true }) {
  const calls: unknown[][] = []
  const state: Record<string, any> = {
    config: { resourceSkills: [], server: { skills: [team('notes')] } },
    setSessionResourceEnabled: async (...args: unknown[]) => { calls.push(['session', ...args]) },
    prepareSkill: async (id: string) => { calls.push(['prepare', id]); if (id === 'broken') throw new Error('download failed') },
    load: async () => { calls.push(['load']); state.config = { ...state.config, server: { skills: [team('notes', afterDownload), team('broken')] } } },
  }
  const useSettings = Object.assign((select: (s: typeof state) => unknown) => select(state), { getState: () => state })
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@/features/settings/store': { useSettings },
    '@/shared/notify-error': { notifyError: (message: unknown) => calls.push(['notify', message]) },
  })
  const { usePrepareSkillCommand } = loader.load(loader.source('widgets/capabilities/usePrepareSkillCommand.ts'))
  return { calls, usePrepareSkillCommand }
}

test('a skill that is only disabled is enabled where the conversation lives; drafts prefetch team packages', async () => {
  const { calls, usePrepareSkillCommand } = fixture()
  const draft: unknown[] = []
  const inDraft = usePrepareSkillCommand({ onDraftChange: (change: unknown) => draft.push(change) })
  assert.equal(await inDraft({ name: 'local', description: '', enableId: 'skill/local' }), undefined)
  assert.equal(await inDraft({ name: 'team', description: '', enableId: 'skill/server/team' }), undefined)
  assert.deepEqual(draft, [{ kind: 'resource', id: 'skill/local', enabled: true }, { kind: 'resource', id: 'skill/server/team', enabled: true }])
  assert.deepEqual(calls, [['prepare', 'team']], 'only the team skill is prepared ahead of session/new')
  calls.length = 0
  await usePrepareSkillCommand({ sessionId: 's1' })({ name: 'team', description: '', enableId: 'skill/server/team' })
  assert.deepEqual(calls, [['session', 's1', 'skill/server/team', true]], 'an existing session prepares after the runtime records the choice')
})

test('an undownloaded skill is enabled, downloaded and resolved to the command name from its package', async () => {
  const { calls, usePrepareSkillCommand } = fixture()
  const prepare = usePrepareSkillCommand({ sessionId: 's1' })
  assert.equal(await prepare({ name: 'Team notes', description: '', resolveId: 'skill/server/notes', enableId: 'skill/server/notes' }), 'notes')
  assert.deepEqual(calls, [['session', 's1', 'skill/server/notes', true], ['prepare', 'notes'], ['load']])
  calls.length = 0
  assert.equal(await prepare({ name: 'Team notes', description: '', resolveId: 'skill/server/notes' }), 'notes', 'an enabled skill only needs the download')
  assert.deepEqual(calls, [['prepare', 'notes'], ['load']])
})

test('a package that is internal or fails to download is reported instead of guessing a command', async () => {
  const internal = fixture({ command_name: 'notes', invokable: false })
  await assert.rejects(internal.usePrepareSkillCommand({ sessionId: 's1' })({ name: 'Team notes', description: '', resolveId: 'skill/server/notes' }),
    { message: 'capabilities.skills.notInvokable name=Team notes' })
  const broken = fixture()
  await assert.rejects(broken.usePrepareSkillCommand({ sessionId: 's1' })({ name: 'Team broken', description: '', resolveId: 'skill/server/broken' }),
    { message: 'capabilities.issues.skillUnavailable' })
  assert.ok(!broken.calls.some(call => call[0] === 'load'), 'no catalog refresh after a failed download')
})
