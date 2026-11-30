/**
 * [INPUT]: 对应片段速度、曲线预设、关键帧和定格编辑的操作。
 * [OUTPUT]: 提供简中和英语的速度面板文案，预设按引擎 ID 查找。
 * [POS]: 两个基础语言包在启动时载入，各附加语言随自己的设计词表载入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export const clipSpeedZh = {
  graph: "速度曲线关键帧",
  instructions: "点击空白处添加关键帧，拖动可移动，点击已有关键帧可删除。",
  speedDirection: "速度与方向",
  preset: "速度 {{rate}}",
  custom: "自定义速度",
  range: "范围：{{min}}（最慢）至 {{max}}（最快）",
  linkedAudio: "应用速度到音频",
  reverseClip: "倒放素材",
  reversed: "已倒放",
  current: "当前设置：{{rate}}",
  currentReversed: "当前设置：{{rate}} · 已倒放",
  curve: "速度曲线",
  duration: "实际时长：{{time}}",
  playback: "播放速度",
  curvePlayback: "曲线播放速度",
  curvePreset: "曲线速度 {{rate}}",
  reverse: "倒放",
  pitch: "音高修正",
  presets: "速度曲线预设",
  keyframes: "变速关键帧",
  keyframesCount: "变速关键帧（{{total}}）",
  deleteKeyframe: "删除速度关键帧 {{position}}",
  freezes: "定格",
  freezesCount: "定格（{{total}}）",
  addFreeze: "在播放头处添加定格",
  freezeDuration: "持续 {{duration}}",
  deleteFreeze: "删除定格 {{position}}",
  reset: "重置速度与效果",
  curves: {
    flash: {
      name: "闪速",
      description: "中段快速加速"
    },
    "smooth-slow-mo": {
      name: "平滑慢动作",
      description: "逐渐减速后再加速"
    },
    "jump-cut": {
      name: "跳切",
      description: "快速与正常速度交替"
    },
    montage: {
      name: "蒙太奇",
      description: "全程逐步加速"
    },
    "hero-moment": {
      name: "高光时刻",
      description: "在高潮处大幅减速"
    },
    "bullet-time": {
      name: "子弹时间",
      description: "中段减速至接近定格"
    }
  }
}

export const clipSpeedEn = {
  graph: "Speed curve keyframes",
  instructions: "Click an empty spot to add a keyframe. Drag a keyframe to move it, or click it to delete it.",
  speedDirection: "Speed and direction",
  preset: "Speed {{rate}}",
  custom: "Custom speed",
  range: "Range: {{min}} (slowest) to {{max}} (fastest)",
  linkedAudio: "Apply speed to linked audio",
  reverseClip: "Reverse clip",
  reversed: "Reversed",
  current: "Current speed: {{rate}}",
  currentReversed: "Current speed: {{rate}} · reversed",
  curve: "Speed curve",
  duration: "Playback duration: {{time}}",
  playback: "Playback speed",
  curvePlayback: "Speed curve playback rate",
  curvePreset: "Curve speed {{rate}}",
  reverse: "Reverse",
  pitch: "Pitch correction",
  presets: "Speed curve presets",
  keyframes: "Speed keyframes",
  keyframesCount: "Speed keyframes ({{total}})",
  deleteKeyframe: "Delete speed keyframe {{position}}",
  freezes: "Freeze frames",
  freezesCount: "Freeze frames ({{total}})",
  addFreeze: "Add freeze frame at playhead",
  freezeDuration: "Duration: {{duration}}",
  deleteFreeze: "Delete freeze frame {{position}}",
  reset: "Reset speed and effects",
  curves: {
    flash: {
      name: "Speed burst",
      description: "Speed up sharply in the middle"
    },
    "smooth-slow-mo": {
      name: "Smooth slow motion",
      description: "Slow down gradually, then speed back up"
    },
    "jump-cut": {
      name: "Jump cut",
      description: "Alternate between fast and normal playback"
    },
    montage: {
      name: "Montage",
      description: "Gradually speed up throughout the clip"
    },
    "hero-moment": {
      name: "Highlight",
      description: "Slow down dramatically at the climax"
    },
    "bullet-time": {
      name: "Bullet time",
      description: "Slow to a near standstill in the middle"
    }
  }
}
