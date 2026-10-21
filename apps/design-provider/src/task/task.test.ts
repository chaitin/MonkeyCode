import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { initializeDesignTask } from './task.ts'

for (const designType of [undefined, 'slide_deck'] as const) test(`PPT instructions retain the full workflow in ${designType ?? 'general'} workspaces`, async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'ppt-task-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const state = await initializeDesignTask(cwd, 's', {
    ...(designType ? { designType, designTypeSource: 'user' as const } : {}),
    templateRef: null, designSystemRef: null, mediaModelId: null,
  })
  const task = readFileSync(join(cwd, state.localDesignPath, 'DESIGN_TASK.md'), 'utf8')
  assert.match(task, /call Skill with the exact name `ppt-designer` and wait for it to load successfully/)
  assert.match(task, /If Skill fails, stop and report the blocker/)
  assert.match(task, /slide_index is the sole page order/)
  assert.match(task, /STORY.md.*DESIGN.md.*visual-plan.json/)
  assert.match(task, /edit-existing-deck/)
  assert.doesNotMatch(task, /keep going as a plain multi-page deck|gates were skipped/)
})
