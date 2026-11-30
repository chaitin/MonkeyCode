/**
 * [INPUT]: 读取 zh-TW/ 下按功能分组的词表。
 * [OUTPUT]: 提供 zh-TW 桌面界面资源，保留各功能的词条键和具名插值。
 * [POS]: 渲染端按语言加载的离线入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import shell from './zh-TW/shell.ts'
import conversation from './zh-TW/conversation.ts'
import workspace from './zh-TW/workspace.ts'
import mediaInspector from './zh-TW/inspector.ts'
import grading from './zh-TW/grading.ts'
import mediaTimeline from './zh-TW/timeline.ts'
import design from './zh-TW/design.ts'
import tools from './zh-TW/tools.ts'
import schedule from './zh-TW/schedule.ts'
import account from './zh-TW/account.ts'
import resources from './zh-TW/resources.ts'
import knowledge from './zh-TW/knowledge.ts'
import preferences from './zh-TW/preferences.ts'

import videoEdit from './zh-TW/video-edit.ts'
import whiteboard from './zh-TW/whiteboard.ts'
import htmlEditor from './zh-TW/html-editor.ts'
import canvasStatus from './zh-TW/canvas-status.ts'
import imageEdit from './zh-TW/image-edit.ts'
import canvasAssets from './zh-TW/canvas-assets.ts'
import pptx from './zh-TW/pptx.ts'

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
