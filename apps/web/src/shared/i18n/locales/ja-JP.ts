/**
 * [INPUT]: 读取 ja-JP/ 下按功能分组的词表。
 * [OUTPUT]: 提供 ja-JP 桌面界面资源，保留各功能的词条键和具名插值。
 * [POS]: 渲染端按语言加载的离线入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import shell from './ja-JP/shell.ts'
import conversation from './ja-JP/conversation.ts'
import workspace from './ja-JP/workspace.ts'
import mediaInspector from './ja-JP/inspector.ts'
import grading from './ja-JP/grading.ts'
import mediaTimeline from './ja-JP/timeline.ts'
import design from './ja-JP/design.ts'
import tools from './ja-JP/tools.ts'
import schedule from './ja-JP/schedule.ts'
import account from './ja-JP/account.ts'
import resources from './ja-JP/resources.ts'
import knowledge from './ja-JP/knowledge.ts'
import preferences from './ja-JP/preferences.ts'

import videoEdit from './ja-JP/video-edit.ts'
import whiteboard from './ja-JP/whiteboard.ts'
import htmlEditor from './ja-JP/html-editor.ts'
import canvasStatus from './ja-JP/canvas-status.ts'
import imageEdit from './ja-JP/image-edit.ts'
import canvasAssets from './ja-JP/canvas-assets.ts'
import pptx from './ja-JP/pptx.ts'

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
