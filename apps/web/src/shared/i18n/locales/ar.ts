/**
 * [INPUT]: 读取 ar/ 下按功能分组的词表。
 * [OUTPUT]: 提供 ar 桌面界面资源，保留各功能的词条键和具名插值。
 * [POS]: 渲染端按语言加载的离线入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import shell from './ar/shell.ts'
import conversation from './ar/conversation.ts'
import workspace from './ar/workspace.ts'
import mediaInspector from './ar/inspector.ts'
import grading from './ar/grading.ts'
import mediaTimeline from './ar/timeline.ts'
import design from './ar/design.ts'
import tools from './ar/tools.ts'
import schedule from './ar/schedule.ts'
import account from './ar/account.ts'
import resources from './ar/resources.ts'
import knowledge from './ar/knowledge.ts'
import preferences from './ar/preferences.ts'

import videoEdit from './ar/video-edit.ts'
import whiteboard from './ar/whiteboard.ts'
import htmlEditor from './ar/html-editor.ts'
import canvasStatus from './ar/canvas-status.ts'
import imageEdit from './ar/image-edit.ts'
import canvasAssets from './ar/canvas-assets.ts'
import pptx from './ar/pptx.ts'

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
