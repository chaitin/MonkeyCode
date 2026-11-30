/**
 * [INPUT]: 读取 es-419/ 下按功能分组的词表。
 * [OUTPUT]: 提供 es-419 桌面界面资源，保留各功能的词条键和具名插值。
 * [POS]: 渲染端按语言加载的离线入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import shell from './es-419/shell.ts'
import conversation from './es-419/conversation.ts'
import workspace from './es-419/workspace.ts'
import mediaInspector from './es-419/inspector.ts'
import grading from './es-419/grading.ts'
import mediaTimeline from './es-419/timeline.ts'
import design from './es-419/design.ts'
import tools from './es-419/tools.ts'
import schedule from './es-419/schedule.ts'
import account from './es-419/account.ts'
import resources from './es-419/resources.ts'
import knowledge from './es-419/knowledge.ts'
import preferences from './es-419/preferences.ts'

import videoEdit from './es-419/video-edit.ts'
import whiteboard from './es-419/whiteboard.ts'
import htmlEditor from './es-419/html-editor.ts'
import canvasStatus from './es-419/canvas-status.ts'
import imageEdit from './es-419/image-edit.ts'
import canvasAssets from './es-419/canvas-assets.ts'
import pptx from './es-419/pptx.ts'

export default {
  videoEdit,
  whiteboard,
  htmlEditor,
  canvasStatus,
  imageEdit,
  canvasAssets,
  pptx,
  ...shell,
  ...conversation,
  ...workspace,
  ...design,
  mediaInspector,
  grading,
  mediaTimeline,
  ...tools,
  ...schedule,
  settings: {
    ...account,
    ...resources,
    ...knowledge,
    ...preferences,
  },
}
