/**
 * [INPUT]: 读取 de-DE/ 下按功能分组的词表。
 * [OUTPUT]: 提供 de-DE 桌面界面资源，保留各功能的词条键和具名插值。
 * [POS]: 渲染端按语言加载的离线入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import shell from './de-DE/shell.ts'
import conversation from './de-DE/conversation.ts'
import workspace from './de-DE/workspace.ts'
import mediaInspector from './de-DE/inspector.ts'
import grading from './de-DE/grading.ts'
import mediaTimeline from './de-DE/timeline.ts'
import design from './de-DE/design.ts'
import tools from './de-DE/tools.ts'
import schedule from './de-DE/schedule.ts'
import account from './de-DE/account.ts'
import resources from './de-DE/resources.ts'
import knowledge from './de-DE/knowledge.ts'
import preferences from './de-DE/preferences.ts'

import videoEdit from './de-DE/video-edit.ts'
import whiteboard from './de-DE/whiteboard.ts'
import htmlEditor from './de-DE/html-editor.ts'
import canvasStatus from './de-DE/canvas-status.ts'
import imageEdit from './de-DE/image-edit.ts'
import canvasAssets from './de-DE/canvas-assets.ts'
import pptx from './de-DE/pptx.ts'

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
