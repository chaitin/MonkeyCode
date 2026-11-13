/**
 * [INPUT]: 依赖稳定的图片能力原因码。
 * [OUTPUT]: 提供检测、不可用、原图恢复的中英文文案。
 * [POS]: 界面图片降级文案；CPU 不兼容不建议重启修复。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export const imageProcessingZh = {
  checking: '正在检测图片功能…', unknown: '图片功能状态未知，操作时将再次检查。',
  unsupported_cpu: '此设备的处理器不支持该图片功能。',
  unsupported_platform: '当前平台不支持该图片功能。',
  load_failed: '图片组件无法加载，请查看诊断信息。',
  probe_failed: '图片组件检测失败，可重启应用后重新检测。',
  runtime_failed: '图片处理进程已退出，请重新执行此操作。',
  unavailable: '当前环境的图片处理功能不可用。', vectorization: '图片矢量化组件不可用，其他图片功能可继续使用。',
  details: '技术详情', saved: '生成已完成，本地图片处理不可用。原图已保留。',
  source: '查看原图', resume: '继续处理原图', resumeHint: '从已受理任务继续，不重新提交生成',
}
export const imageProcessingEn = {
  checking: 'Checking image features…', unknown: 'Image feature status is unknown; operations will check again.',
  unsupported_cpu: 'This processor does not support this image feature.',
  unsupported_platform: 'This platform does not support this image feature.',
  load_failed: 'The image component could not be loaded. Check diagnostics.',
  probe_failed: 'The image component check failed. Restart the app to check again.',
  runtime_failed: 'The image processing process exited. Run this operation again.',
  unavailable: 'Image processing is unavailable in this environment.', vectorization: 'Image vectorization is unavailable. Other image features remain available.',
  details: 'Technical details', saved: 'Generation completed, but local image processing is unavailable. The original image was saved.',
  source: 'View original image', resume: 'Continue processing', resumeHint: 'Continue the accepted task without submitting generation again',
}
