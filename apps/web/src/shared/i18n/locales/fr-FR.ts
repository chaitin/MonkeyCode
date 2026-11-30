/**
 * [INPUT]: 读取 fr-FR/ 下按功能分组的词表。
 * [OUTPUT]: 提供 fr-FR 桌面界面资源，保留各功能的词条键和具名插值。
 * [POS]: 渲染端按语言加载的离线入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import shell from './fr-FR/shell.ts'
import conversation from './fr-FR/conversation.ts'
import workspace from './fr-FR/workspace.ts'
import mediaInspector from './fr-FR/inspector.ts'
import grading from './fr-FR/grading.ts'
import mediaTimeline from './fr-FR/timeline.ts'
import design from './fr-FR/design.ts'
import tools from './fr-FR/tools.ts'
import schedule from './fr-FR/schedule.ts'
import account from './fr-FR/account.ts'
import resources from './fr-FR/resources.ts'
import knowledge from './fr-FR/knowledge.ts'
import preferences from './fr-FR/preferences.ts'

import videoEdit from './fr-FR/video-edit.ts'
import whiteboard from './fr-FR/whiteboard.ts'
import htmlEditor from './fr-FR/html-editor.ts'
import canvasStatus from './fr-FR/canvas-status.ts'
import imageEdit from './fr-FR/image-edit.ts'
import canvasAssets from './fr-FR/canvas-assets.ts'
import pptx from './fr-FR/pptx.ts'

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
