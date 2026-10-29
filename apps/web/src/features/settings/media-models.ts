/**
 * [INPUT]: 依赖 protocol 媒体类型、已核对的后端型号契约及 Agnes Video 2.5 默认值。
 * [OUTPUT]: 个人媒体模型创建预设与管理 API 配置投影；Agnes 仅开放服务端接受的四种模式。
 * [POS]: 设置表单的初始能力，不覆盖服务端目录的运行时能力。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ImageModelConfig, MediaModelProvider, UserVideoModelConfig, VideoMode, VideoModelConfig } from '@monkeyai/protocol'

export interface MediaModelPreset {
  id: string
  label: string
  kind: 'image' | 'video'
  provider: MediaModelProvider
  modelId: string
  fixedModel?: boolean
  image?: Required<Pick<ImageModelConfig, 'qualities' | 'aspect_ratios' | 'default_quality' | 'default_aspect_ratio'>>
  video?: Pick<VideoModelConfig, 'modes' | 'params' | 'param_rules' | 'defaults'>
}
const RATIOS = ['1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3', '21:9']
const VIDEO_RATIOS = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16']
const ALL_MODES: VideoMode[] = ['text_to_video', 'image_to_video', 'last_frame_to_video', 'first_last_to_video', 'reference_image_to_video']
const FRAME_MODES: VideoMode[] = ['image_to_video', 'last_frame_to_video', 'first_last_to_video']
const AGNES_MODES: VideoMode[] = ['text_to_video', 'image_to_video', 'first_last_to_video', 'reference_image_to_video']
const image = (): NonNullable<MediaModelPreset['image']> => ({ qualities: ['1K', '2K', '4K'], aspect_ratios: [...RATIOS], default_quality: '2K', default_aspect_ratio: '1:1' })
const rule = (modes: VideoMode[], name: string, choices: string[]) => ({ when: { modes }, name, choices })
function video(modes: VideoMode[], resolutions: string[], ratios: string[], min: number, max: number, rules: NonNullable<VideoModelConfig['param_rules']> = [], audio = false, defaultDuration = 6): NonNullable<MediaModelPreset['video']> {
  const params: VideoModelConfig['params'] = [
    { name: 'resolution', type: 'string', choices: resolutions },
    { name: 'aspect_ratio', type: 'string', choices: ratios },
    { name: 'duration_seconds', type: 'integer', min, max, step: 1 },
    ...(audio ? [{ name: 'generate_audio', type: 'boolean', choices: [true, false] }] : []),
  ]
  const defaults: VideoModelConfig['defaults'] = {}
  for (const mode of modes) {
    const choices = (name: string, values: string[]) => rules.filter(item => item.name === name && item.when.modes?.includes(mode)).reduce((list, item) => list.filter(value => item.choices?.includes(value)), values)
    defaults[mode] = { resolution: choices('resolution', resolutions)[0], aspect_ratio: choices('aspect_ratio', ratios)[0], duration_seconds: defaultDuration, ...(audio ? { generate_audio: true } : {}) }
  }
  return { modes, params, param_rules: rules, defaults }
}
export const MEDIA_MODEL_PRESETS: readonly MediaModelPreset[] = [
  { id: 'gpt-images', label: 'GPT Image · Images API', kind: 'image', provider: 'openai_images', modelId: 'gpt-image-2.5-sunburst', image: image() },
  { id: 'gpt-responses', label: 'GPT Image · Responses API', kind: 'image', provider: 'openai_responses_image', modelId: 'gpt-5', image: image() },
  { id: 'grok-image', label: 'Grok Image', kind: 'image', provider: 'xai', modelId: 'grok-imagine-image-2.0', image: image() },
  { id: 'agnes-image', label: 'Agnes Image 2.5 Flash', kind: 'image', provider: 'agnes', modelId: 'agnes-image-2.5-flash', fixedModel: true, image: image() },
  { id: 'grok-video', label: 'Grok Imagine Video 1.5', kind: 'video', provider: 'xai', modelId: 'grok-imagine-video-1.5', fixedModel: true,
    video: video(['text_to_video', 'image_to_video', 'reference_image_to_video'], ['720p', '480p', '1080p'], ['16:9', '9:16', 'adaptive'], 1, 15, [rule(['text_to_video', 'reference_image_to_video'], 'aspect_ratio', ['16:9', '9:16']), rule(['image_to_video'], 'aspect_ratio', ['adaptive']), rule(['reference_image_to_video'], 'resolution', ['480p', '720p'])]) },
  { id: 'minimax-video', label: 'MiniMax H3', kind: 'video', provider: 'minimax', modelId: 'MiniMax-H3', fixedModel: true,
    video: video(ALL_MODES, ['768P', '2K'], ['adaptive', ...VIDEO_RATIOS], 4, 15, [rule(['text_to_video'], 'aspect_ratio', VIDEO_RATIOS), rule(FRAME_MODES, 'aspect_ratio', ['adaptive'])]) },
  { id: 'agnes-video', label: 'Agnes Video 2.5', kind: 'video', provider: 'agnes', modelId: 'agnes-video-2.5', fixedModel: true,
    video: video(AGNES_MODES, ['720P', '1080P', '1K', '2K'], ['16:9', ...VIDEO_RATIOS.filter(ratio => ratio !== '16:9')], 4, 12, [], false, 5) },
  { id: 'agnes-video-flash', label: 'Agnes Video 2.5 Flash', kind: 'video', provider: 'agnes', modelId: 'agnes-video-2.5-flash', fixedModel: true,
    video: video(AGNES_MODES, ['720P'], ['16:9', ...VIDEO_RATIOS.filter(ratio => ratio !== '16:9')], 4, 12, [], false, 5) },
  { id: 'seedance-2.0', label: 'Seedance 2.0', kind: 'video', provider: 'volcengine', modelId: 'doubao-seedance-2-0-260128', fixedModel: true,
    video: video(ALL_MODES.filter(mode => mode !== 'last_frame_to_video'), ['720p', '480p', '1080p', '4k'], ['adaptive', ...VIDEO_RATIOS], 4, 15, [], true) },
  { id: 'seedance-2.5', label: 'Seedance 2.5', kind: 'video', provider: 'volcengine', modelId: 'doubao-seedance-2-5-260628', fixedModel: true,
    video: video(ALL_MODES.filter(mode => mode !== 'last_frame_to_video'), ['720p', '480p', '1080p'], ['adaptive', ...VIDEO_RATIOS], 4, 30, [rule(['image_to_video', 'first_last_to_video'], 'aspect_ratio', ['adaptive'])], true) },
]

export function presetForModel(model: { kind?: string; provider?: string; model_id: string }): MediaModelPreset | undefined {
  return MEDIA_MODEL_PRESETS.find(preset => preset.kind === model.kind && preset.provider === model.provider && (!preset.fixedModel || preset.modelId === model.model_id))
}

export function userVideoConfig(config: UserVideoModelConfig): UserVideoModelConfig {
  return {
    modes: [...config.modes],
    defaults: Object.fromEntries(config.modes.map(mode => [mode, { ...config.defaults[mode] }])),
    ...(config.limits ? { limits: Object.fromEntries(Object.entries(config.limits).filter(([mode]) => config.modes.includes(mode as VideoMode))) } : {}),
  }
}
