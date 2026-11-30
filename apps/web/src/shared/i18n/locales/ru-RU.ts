/**
 * [INPUT]: 读取 ru-RU/ 下按功能分组的词表。
 * [OUTPUT]: 提供 ru-RU 桌面界面资源，保留各功能的词条键和具名插值。
 * [POS]: 渲染端按语言加载的离线入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import shell from './ru-RU/shell.ts'
import conversation from './ru-RU/conversation.ts'
import workspace from './ru-RU/workspace.ts'
import mediaInspector from './ru-RU/inspector.ts'
import grading from './ru-RU/grading.ts'
import mediaTimeline from './ru-RU/timeline.ts'
import design from './ru-RU/design.ts'
import tools from './ru-RU/tools.ts'
import schedule from './ru-RU/schedule.ts'
import account from './ru-RU/account.ts'
import resources from './ru-RU/resources.ts'
import knowledge from './ru-RU/knowledge.ts'
import preferences from './ru-RU/preferences.ts'

import videoEdit from './ru-RU/video-edit.ts'
import whiteboard from './ru-RU/whiteboard.ts'
import htmlEditor from './ru-RU/html-editor.ts'
import canvasStatus from './ru-RU/canvas-status.ts'
import imageEdit from './ru-RU/image-edit.ts'
import canvasAssets from './ru-RU/canvas-assets.ts'
import pptx from './ru-RU/pptx.ts'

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
