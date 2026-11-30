/**
 * [INPUT]: 读取 ko-KR/ 下按功能分组的词表。
 * [OUTPUT]: 提供 ko-KR 桌面界面资源，保留各功能的词条键和具名插值。
 * [POS]: 渲染端按语言加载的离线入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import shell from './ko-KR/shell.ts'
import conversation from './ko-KR/conversation.ts'
import workspace from './ko-KR/workspace.ts'
import mediaInspector from './ko-KR/inspector.ts'
import grading from './ko-KR/grading.ts'
import mediaTimeline from './ko-KR/timeline.ts'
import design from './ko-KR/design.ts'
import tools from './ko-KR/tools.ts'
import schedule from './ko-KR/schedule.ts'
import account from './ko-KR/account.ts'
import resources from './ko-KR/resources.ts'
import knowledge from './ko-KR/knowledge.ts'
import preferences from './ko-KR/preferences.ts'

import videoEdit from './ko-KR/video-edit.ts'
import whiteboard from './ko-KR/whiteboard.ts'
import htmlEditor from './ko-KR/html-editor.ts'
import canvasStatus from './ko-KR/canvas-status.ts'
import imageEdit from './ko-KR/image-edit.ts'
import canvasAssets from './ko-KR/canvas-assets.ts'
import pptx from './ko-KR/pptx.ts'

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
