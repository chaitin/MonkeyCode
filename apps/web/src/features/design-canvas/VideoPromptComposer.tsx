/**
 * [INPUT]: 读取视频模型配置、脚本正文、参考素材路径、当前桌面语言和提交回调。
 * [OUTPUT]: 提供 VideoPromptComposer、素材选项与生成请求类型，以及模式参数查询。
 * [POS]: 在选中视频节点上组装生成请求。界面翻译操作与错误，脚本解析保留正文、路径、槽位和顺序。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { MAX_VIDEO_DURATION_SECONDS, MAX_VIDEO_REFERENCES, videoParameterAllowed, videoConditionMatches, videoParameterConstraint as parameterConstraint, type ModelListing, type VideoCanvasNode, type VideoGenerationParameters, type VideoMode } from '@monkeyai/protocol'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowUp02Icon, Maximize01Icon, Minimize01Icon, PlusSignIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { SlidingTrack } from '@monkeyai/ui/components/sliding-indicator'
import { Popover, PopoverContent, PopoverTrigger } from '@monkeyai/ui/components/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { useWorkspaceMediaUrl } from './MediaProjectVisuals'
import { clamp } from './video-frame-source'
import { scriptGenerationDuration, scriptReferenceBindings, scriptReferenceErrors, videoPromptWithTexts } from './video-script-materials'
import { submitOnEnter } from '@/shared/ui/prompt-keys'
import { FileTypeIcon } from '@/shared/FileTypeIcon'
import '@/shared/ui/composer.css'

type ComposerMode = 'text' | 'reference' | 'first' | 'last' | 'first-last'
export interface VideoFrameOption { id: string; title: string; sourcePath: string }
export interface VideoTextOption { id: string; title: string; content: string }
export interface VideoMediaOption extends VideoFrameOption { role: 'reference_audio' | 'reference_video' }
const MEDIA_ROLE_KEYS = { reference_audio: 'audioRef', reference_video: 'videoRef' } as const

function textMaterialLabel(option: VideoTextOption, untitled: string) {
  const lines = option.content.split(/\r?\n/).map(line => line
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s*|[-+*]\s+|\d+[.)]\s+)/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]/g, '').trim()).filter(line => line && !/^[-=]+$/.test(line))
  const title = option.title.trim()
  return {
    title: title && !/^(?:文本(?:容器)?|未命名(?:文本(?:容器)?)?)$/.test(title) ? title : lines[0] || untitled,
    preview: lines.join(' ').slice(0, 120),
  }
}

function MaterialIcon({ image = false }: { image?: boolean }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{image ? <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="8" cy="9" r="1.5" /><path d="m4 18 5-5 4 4 3-3 4 4" /></> : <><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" /><path d="M14 3v6h6M8 13h8M8 17h5" /></>}</svg>
}

export interface VideoGenerationRequest { mode: VideoMode; references: Array<{ role: 'first_frame' | 'last_frame' | 'reference_image' | VideoMediaOption['role']; sourcePath: string; startSeconds?: number; requireAudio?: boolean }> }
const MODEL_ICON = <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 7v2M4 5v6M6 3.5v9M8 6v4M10 4.5v7M12 6v4M14 7v2" /></svg>
// 与会话输入框的媒体模型面板同一个对勾，尺寸写在属性上，不受各处 svg 规则影响
const MODEL_CHECK = <svg viewBox="0 0 16 16" width={13} height={13} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round"><path d="M3.5 8.5l3 3 6-7" /></svg>
const COMPOSER_VIDEO_MODES: Record<ComposerMode, VideoMode> = { text: 'text_to_video', reference: 'reference_image_to_video', first: 'image_to_video', last: 'last_frame_to_video', 'first-last': 'first_last_to_video' }
const defaultComposerMode = (model: ModelListing | undefined): ComposerMode => (Object.keys(COMPOSER_VIDEO_MODES) as ComposerMode[]).find(mode => model?.video_config?.modes.includes(COMPOSER_VIDEO_MODES[mode])) ?? 'text'

function stringChoices(values: unknown[] | undefined): string[] {
  return values?.filter((value): value is string => typeof value === 'string') ?? []
}

type VideoParameterConstraint = { choices?: unknown[]; min?: number; max?: number; step?: number }

export function videoParameterConstraint(model: ModelListing | undefined, mode: VideoMode, name: string, parameters: Record<string, unknown> = {}): VideoParameterConstraint | undefined {
  return parameterConstraint(model?.video_config, mode, name, parameters)
}

export function videoAspectRatios(model: ModelListing | undefined, mode: VideoMode): string[] {
  return stringChoices(videoParameterConstraint(model, mode, 'aspect_ratio')?.choices)
}

function MaterialThumb({ sessionId, sourcePath }: { sessionId: string; sourcePath: string }) {
  const url = useWorkspaceMediaUrl(sessionId, sourcePath)
  return <span className="design-video-material-thumb">{url ? <img src={url} alt="" /> : <MaterialIcon image />}</span>
}

function FrameThumb({ sessionId, sourcePath }: { sessionId: string; sourcePath: string }) {
  const url = useWorkspaceMediaUrl(sessionId, sourcePath)
  return url ? <img src={url} alt="" /> : <MaterialIcon image />
}

export function VideoPromptComposer({ sessionId, node, models = [], disabled, frameOptions = [], textOptions = [], mediaOptions = [], onSubmit, onAspectRatioChange }: { sessionId: string; node: VideoCanvasNode; models?: ModelListing[]; disabled?: boolean; frameOptions?: VideoFrameOption[]; textOptions?: VideoTextOption[]; mediaOptions?: VideoMediaOption[]; onSubmit?(prompt: string, parameters: VideoGenerationParameters, generation?: VideoGenerationRequest): Promise<void> | void; onAspectRatioChange?(aspectRatio: string): Promise<void> | void }) {
  const { t, i18n } = useTranslation()
  const seconds = useMemo(() => new Intl.NumberFormat(i18n.language, { style: 'unit', unit: 'second', unitDisplay: 'narrow' }), [i18n.language])
  const number = useMemo(() => new Intl.NumberFormat(i18n.language), [i18n.language])
  const list = useMemo(() => new Intl.ListFormat(i18n.language), [i18n.language])
  const [prompt, setPrompt] = useState('')
  const [selectedTexts, setSelectedTexts] = useState<VideoTextOption[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [modelOpen, setModelOpen] = useState(false)
  const [framePicker, setFramePicker] = useState<'material' | 'first_frame' | 'last_frame'>()
  const material = (key: string, values?: Record<string, string | number>) => t('videoEdit.materials.' + key, values)
  const bindingMessage = (key: string, values?: Record<string, string | number>) => t('videoEdit.bindings.' + key, values)
  const [materialIssue, setMaterialIssue] = useState<'capacity' | 'unsupportedDuration' | { length: number }>()
  const promptInput = useRef<HTMLTextAreaElement>(null)
  const focusPromptAfterPicker = useRef(false)
  const [firstFrameId, setFirstFrameId] = useState('')
  const [lastFrameId, setLastFrameId] = useState('')
  const [referenceIds, setReferenceIds] = useState<string[]>([])
  const [mediaIds, setMediaIds] = useState<string[]>([])
  const [videoReferenceId, setVideoReferenceId] = useState<string>()
  const [videoReferenceOptions, setVideoReferenceOptions] = useState<Record<string, { startSeconds?: string; invalidStart?: boolean; requireAudio?: boolean }>>({})
  const [seed, setSeed] = useState<string>()
  const [inheritParameters, setInheritParameters] = useState(true)
  const settingsPanel = useRef<HTMLElement>(null)
  const settingsTrigger = useRef<HTMLButtonElement>(null)
  const modelPanel = useRef<HTMLElement>(null)
  const modelTrigger = useRef<HTMLButtonElement>(null)
  const [preferredGenerationMode, setGenerationMode] = useState<ComposerMode>('text')
  const [aspectRatio, setAspectRatio] = useState('')
  const [resolution, setResolution] = useState('')
  const [duration, setDuration] = useState('')
  const [generateAudio, setGenerateAudio] = useState<boolean>()
  const [modelId, setModelId] = useState(node.parameters?.model ?? '')
  const videoModels = useMemo(() => models.filter(model => model.kind === 'video' && model.ready), [models])
  const videoModel = useMemo(() => videoModels.find(model => model.id === modelId || model.model === modelId) ?? (modelId ? undefined : videoModels[0]), [modelId, videoModels])
  const canChooseModel = videoModels.length > 1 || (!videoModel && videoModels.length > 0)
  // 配了什么就说什么：目录里一个视频模型都没有时不摆模型入口，也不写「默认视频模型」占位
  const videoModelName = videoModel?.display_name ?? node.parameters?.model ?? ''
  const availableModes = useMemo(() => new Set(videoModel?.video_config?.modes ?? []), [videoModel])
  const preferredMode = availableModes.has(COMPOSER_VIDEO_MODES[preferredGenerationMode]) ? preferredGenerationMode : defaultComposerMode(videoModel)
  const isKeyframeMode = preferredMode === 'first' || preferredMode === 'last' || preferredMode === 'first-last'
  const generationMode = isKeyframeMode && firstFrameId && !lastFrameId && availableModes.has('image_to_video') ? 'first' : isKeyframeMode && lastFrameId && !firstFrameId && availableModes.has('last_frame_to_video') ? 'last' : isKeyframeMode && firstFrameId && lastFrameId && availableModes.has('first_last_to_video') ? 'first-last' : preferredMode
  const videoMode = COMPOSER_VIDEO_MODES[generationMode]
  const imageComposerMode = (['reference', 'first', 'last', 'first-last'] as const).find(mode => {
    const spec = videoModel?.video_config?.reference_modes?.find(spec => spec.mode === COMPOSER_VIDEO_MODES[mode])
    return availableModes.has(COMPOSER_VIDEO_MODES[mode]) && (mode !== 'reference' || !spec || [...spec.required_roles, ...spec.optional_roles].includes('reference_image'))
  })
  const frameTabMode = (['first-last', 'first', 'last'] as const).find(mode => availableModes.has(COMPOSER_VIDEO_MODES[mode]))
  const tabModes: ComposerMode[] = [...availableModes.has('reference_image_to_video') ? ['reference' as const] : [], ...frameTabMode ? [frameTabMode] : []]
  const modeDefaults = videoModel?.video_config?.defaults?.[videoMode]
  const isAgnes = /^agnes-video-2\.5(?:-flash)?(?:@|$)/.test(videoModel?.model ?? '')
  const parameterContext = { ...modeDefaults, ...(inheritParameters && node.parameters?.resolution ? { resolution: node.parameters.resolution } : {}), ...(inheritParameters && node.parameters?.aspectRatio ? { aspect_ratio: node.parameters.aspectRatio } : {}), ...(resolution ? { resolution } : {}), ...(aspectRatio ? { aspect_ratio: aspectRatio } : {}) }
  const ratioValues = stringChoices(videoParameterConstraint(videoModel, videoMode, 'aspect_ratio', parameterContext)?.choices)
  const resolutionValues = stringChoices(videoParameterConstraint(videoModel, videoMode, 'resolution', parameterContext)?.choices)
  const inherited = useMemo(() => ({
    aspectRatio: inheritParameters ? node.parameters?.aspectRatio ?? '' : '',
    resolution: inheritParameters ? node.parameters?.resolution ?? '' : '',
    duration: inheritParameters && (!node.empty || node.parameters?.model) ? node.parameters?.durationSeconds ?? (node.durationMs ? node.durationMs / 1000 : undefined) : undefined,
  }), [inheritParameters, node.durationMs, node.empty, node.parameters])
  const supportsAudio = videoModel?.video_config?.params.some(parameter => parameter.name === 'generate_audio' && parameter.type === 'boolean') ?? false
  const selectedAudio = generateAudio ?? (inheritParameters ? node.parameters?.generateAudio : undefined) ?? (modeDefaults?.generate_audio === true)
  const defaultAspectRatio = isAgnes ? '16:9' : typeof modeDefaults?.aspect_ratio === 'string' ? modeDefaults.aspect_ratio : ''
  const selectedAspectRatioValue = ratioValues.includes(aspectRatio) ? aspectRatio : ratioValues.includes(inherited.aspectRatio) ? inherited.aspectRatio : ratioValues.includes(defaultAspectRatio) ? defaultAspectRatio : ratioValues[0] ?? ''
  const selectedAspectRatio = selectedAspectRatioValue === 'adaptive' ? t('videoEdit.generation.adaptive') : selectedAspectRatioValue || t('videoEdit.generation.unavailable')
  const defaultResolution = typeof modeDefaults?.resolution === 'string' ? modeDefaults.resolution : ''
  const selectedResolution = resolutionValues.includes(resolution) ? resolution : resolutionValues.includes(inherited.resolution) ? inherited.resolution : resolutionValues.includes(defaultResolution) ? defaultResolution : resolutionValues[0] ?? ''
  useEffect(() => {
    if (!settingsOpen) return
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target || settingsPanel.current?.contains(target) || settingsTrigger.current?.contains(target) || target instanceof Element && target.closest('.design-video-model')) return
      setSettingsOpen(false)
    }
    document.addEventListener('pointerdown', closeOutside, true)
    return () => document.removeEventListener('pointerdown', closeOutside, true)
  }, [settingsOpen])
  useEffect(() => {
    if (!modelOpen) return
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target || modelPanel.current?.contains(target) || modelTrigger.current?.contains(target)) return
      setModelOpen(false)
    }
    document.addEventListener('pointerdown', closeOutside, true)
    return () => document.removeEventListener('pointerdown', closeOutside, true)
  }, [modelOpen])
  const selectedContext = { ...parameterContext, aspect_ratio: selectedAspectRatioValue, resolution: selectedResolution, ...(supportsAudio ? { generate_audio: selectedAudio } : {}) }
  const durationConstraint = videoParameterConstraint(videoModel, videoMode, 'duration_seconds', selectedContext)
  const seedDefinition = videoModel?.video_config?.params.find(parameter => parameter.name === 'seed' && parameter.type === 'integer')
  const seedConstraint = videoParameterConstraint(videoModel, videoMode, 'seed', selectedContext)
  const seedValue = seed ?? (inheritParameters && node.parameters?.seed !== undefined ? String(node.parameters.seed) : typeof modeDefaults?.seed === 'number' ? String(modeDefaults.seed) : '')
  const seedNumber = seedValue.trim() ? Number(seedValue) : undefined
  const seedError = seedDefinition && seedNumber !== undefined && (!seedConstraint || !videoParameterAllowed(seedNumber, seedDefinition, seedConstraint)) ? t('videoEdit.generation.invalidSeed') : ''
  const durationValues = durationConstraint ? Array.from({ length: MAX_VIDEO_DURATION_SECONDS }, (_, index) => index + 1).filter(value => videoParameterAllowed(value, { type: 'integer' }, durationConstraint)) : [1]
  const durationMin = durationValues[0] ?? 1
  const durationMax = durationValues.at(-1) ?? durationMin
  const durationStep = durationConstraint?.step ?? 1
  const configuredDuration = isAgnes && durationValues.includes(5) ? 5 : typeof modeDefaults?.duration_seconds === 'number' ? modeDefaults.duration_seconds : durationMin
  const inheritedDuration = Number(inherited.duration)
  const defaultDuration = Number.isFinite(inheritedDuration) && inheritedDuration > 0 ? inheritedDuration : configuredDuration
  const requestedDuration = clamp(Number(duration || defaultDuration), durationMin, durationMax)
  const selectedDuration = durationValues.reduce((nearest, value) => Math.abs(value - requestedDuration) < Math.abs(nearest - requestedDuration) ? value : nearest, durationMin)
  const durationIndex = durationValues.indexOf(selectedDuration)
  const promptMaxCharacters = videoModel?.video_config?.prompt_max_characters ?? 2000
  const materialError = typeof materialIssue === 'object' ? bindingMessage('attachLimit', { length: materialIssue.length, max: promptMaxCharacters })
    : materialIssue ? bindingMessage(materialIssue) : ''
  const generationPrompt = videoPromptWithTexts(prompt, selectedTexts)
  const promptTooLong = generationPrompt.length > promptMaxCharacters
  const promptRules = videoModel?.video_config?.prompt_required_when
  const promptRequired = promptRules ? promptRules.some(condition => videoConditionMatches(condition, videoMode, { aspect_ratio: selectedAspectRatioValue, resolution: selectedResolution, duration_seconds: selectedDuration, ...(supportsAudio ? { generate_audio: selectedAudio } : {}) })) : true
  const promptReady = Boolean(generationPrompt) || !promptRequired
  const referenceSpec = videoModel?.video_config?.reference_modes?.find(spec => spec.mode === videoMode)
  const supportsReferenceRole = (role: string) => !referenceSpec || [...referenceSpec.required_roles, ...referenceSpec.optional_roles].includes(role)
  const isAgnesFlash = /^agnes-video-2\.5-flash(?:@|$)/.test(videoModel?.model ?? '')
  const maxReferences = supportsReferenceRole('reference_image') ? Math.min(isAgnesFlash ? 5 : MAX_VIDEO_REFERENCES, videoModel?.video_config?.references?.find(reference => reference.role === 'reference_image')?.max_count ?? 9) : 0
  const mediaSpecs = (videoModel?.video_config?.references ?? []).filter(spec => (spec.role === 'reference_audio' || spec.role === 'reference_video') && spec.max_count > 0 && supportsReferenceRole(spec.role) && !(isAgnesFlash && spec.role === 'reference_video')).map(spec => isAgnesFlash && spec.role === 'reference_audio' ? { ...spec, max_count: Math.min(3, spec.max_count) } : spec)
  const supportsVideoReferenceOptions = isAgnes && mediaSpecs.some(spec => spec.role === 'reference_video')
  const selectedMedia = mediaIds.flatMap(id => mediaOptions.find(option => option.id === id) ?? [])
  const referenceCount = referenceIds.filter(id => frameOptions.some(option => option.id === id)).length + selectedMedia.length
  const mediaAllowed = selectedMedia.every(option => mediaSpecs.some(spec => spec.role === option.role && selectedMedia.filter(item => item.role === option.role).length <= spec.max_count))
  const firstFrame = frameOptions.find(option => option.id === firstFrameId)
  const lastFrame = frameOptions.find(option => option.id === lastFrameId)
  const referenceFrames = referenceIds.flatMap(id => frameOptions.find(option => option.id === id) ?? [])
  const requiredFrameSlots = generationMode === 'first-last' ? ['first_frame', 'last_frame'] as const : generationMode === 'first' ? ['first_frame'] as const : generationMode === 'last' ? ['last_frame'] as const : []
  const frameSlots = isKeyframeMode && availableModes.has('first_last_to_video') ? ['first_frame', 'last_frame'] as const : requiredFrameSlots
  const referenceRoles = [...referenceFrames.map(() => 'reference_image'), ...selectedMedia.map(option => option.role)]
  const referencesReady = referenceCount > 0 && referenceCount <= MAX_VIDEO_REFERENCES && referenceFrames.length <= maxReferences && mediaAllowed && (referenceSpec?.required_roles.every(role => referenceRoles.includes(role)) ?? true)
  const framesReady = availableModes.has(videoMode) && (!durationConstraint || durationValues.length > 0) && (requiredFrameSlots.length ? requiredFrameSlots.every(role => role === 'first_frame' ? firstFrame : lastFrame) : generationMode === 'reference' ? referencesReady : true)
  const generation: VideoGenerationRequest = { mode: videoMode, references: generationMode === 'reference' ? [...referenceFrames.map(frame => ({ role: 'reference_image' as const, sourcePath: frame.sourcePath })), ...selectedMedia.map(option => {
    const options = supportsVideoReferenceOptions && option.role === 'reference_video' ? videoReferenceOptions[option.id] : undefined
    return { role: option.role, sourcePath: option.sourcePath, ...(options?.startSeconds?.trim() ? { startSeconds: Number(options.startSeconds) } : {}), ...(options?.requireAudio === undefined ? {} : { requireAudio: options.requireAudio }) }
  })] : requiredFrameSlots.flatMap(role => {
    const frame = role === 'first_frame' ? firstFrame : lastFrame
    return frame ? [{ role, sourcePath: frame.sourcePath }] : []
  }) }
  const scriptReferences = scriptReferenceBindings(selectedTexts, frameOptions)
  const scriptTiming = scriptGenerationDuration(selectedTexts)
  const timingError = scriptTiming.error ? bindingMessage(scriptTiming.error)
    : scriptTiming.duration !== undefined && !durationConstraint ? bindingMessage('noTiming')
    : scriptTiming.duration !== undefined && scriptTiming.duration !== selectedDuration ? bindingMessage('timingMismatch', { required: scriptTiming.duration, selected: selectedDuration }) : ''
  const referenceErrors = scriptReferenceErrors(scriptReferences, videoMode, generation.references).map(({ key, ...values }) => bindingMessage(key, values))
  const mediaError = generationMode === 'reference' && !mediaAllowed ? bindingMessage('mediaMismatch') : ''
  const videoReferenceErrors = supportsVideoReferenceOptions && generationMode === 'reference' ? selectedMedia.flatMap(option => {
    const value = option.role === 'reference_video' ? videoReferenceOptions[option.id]?.startSeconds?.trim() : undefined
    return videoReferenceOptions[option.id]?.invalidStart || value && (!Number.isFinite(Number(value)) || Number(value) < 0) ? [bindingMessage('badStart', { title: option.title })] : []
  }) : []
  const scriptErrors = [...referenceErrors, ...(timingError ? [timingError] : []), ...(seedError ? [seedError] : []), ...(mediaError ? [mediaError] : []), ...videoReferenceErrors]
  const matchScriptReferences = () => {
    if (scriptReferences.errors.length) { setMaterialIssue(undefined); return }
    const bindings = scriptReferences.bindings
    const starts = bindings.filter(binding => binding.role === 'first_frame')
    const ends = bindings.filter(binding => binding.role === 'last_frame')
    const assets = bindings.filter(binding => binding.role === 'reference_image')
    let mode: ComposerMode | undefined
    if (!assets.length && starts.length === 1 && ends.length === 1 && availableModes.has('first_last_to_video')) mode = 'first-last'
    else if (!assets.length && starts.length === 1 && !ends.length && availableModes.has('image_to_video')) mode = 'first'
    else if (!assets.length && !starts.length && ends.length === 1 && availableModes.has('last_frame_to_video')) mode = 'last'
    else if (bindings.length && availableModes.has('reference_image_to_video')) mode = 'reference'
    const ids = [...new Set(bindings.map(binding => binding.image.id))]
    if (!mode || mode === 'reference' && ids.length > maxReferences) { setMaterialIssue('capacity'); return }
    if (scriptTiming.duration !== undefined) {
      const constraint = videoParameterConstraint(videoModel, COMPOSER_VIDEO_MODES[mode], 'duration_seconds', selectedContext)
      if (!constraint || !videoParameterAllowed(scriptTiming.duration, { type: 'integer' }, constraint)) { setMaterialIssue('unsupportedDuration'); return }
      setDuration(String(scriptTiming.duration))
    }
    setGenerationMode(mode)
    setReferenceIds(mode === 'reference' ? ids : [])
    setFirstFrameId(mode === 'first' || mode === 'first-last' ? starts[0]!.image.id : '')
    setLastFrameId(mode === 'last' || mode === 'first-last' ? ends[0]!.image.id : '')
    setAspectRatio('')
    setMaterialIssue(undefined)
  }
  const copyNodeId = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) void navigator.clipboard.writeText(node.id).catch(() => {})
  }
  const changePicker = (picker: NonNullable<typeof framePicker>, open: boolean) => {
    setFramePicker(current => open ? picker : current === picker ? undefined : current)
    if (open) {
      focusPromptAfterPicker.current = false
      setMaterialIssue(undefined)
      setSettingsOpen(false)
      setModelOpen(false)
      setVideoReferenceId(undefined)
    }
  }
  const removeMedia = (id: string) => {
    setMediaIds(ids => ids.filter(value => value !== id))
    setVideoReferenceOptions(options => { const next = { ...options }; delete next[id]; return next })
    setVideoReferenceId(current => current === id ? undefined : current)
  }
  const pickerImageMode = generationMode === 'text' ? imageComposerMode : generationMode
  // 已经选好画面素材时换模型保留当前生成方式和素材（否则用户得重挑一遍）；没有素材时回到新模型的默认方式。
  const selectVideoModel = (model: ModelListing) => {
    const keepFrames = Boolean(firstFrameId || lastFrameId || referenceIds.length || mediaIds.length) && (model.video_config?.modes ?? []).includes(videoMode)
    setModelId(model.id)
    setInheritParameters(model.id === node.parameters?.model || model.model === node.parameters?.model)
    setSeed(undefined)
    setVideoReferenceId(undefined)
    if (!keepFrames) {
      setGenerationMode(defaultComposerMode(model))
      setFirstFrameId('')
      setLastFrameId('')
      setReferenceIds([])
      setMediaIds([])
      setVideoReferenceOptions({})
    }
    setAspectRatio('')
    setResolution('')
    setDuration('')
    setGenerateAudio(undefined)
    setFramePicker(undefined)
    setModelOpen(false)
    setMaterialIssue(undefined)
  }
  const selectImage = (option: VideoFrameOption) => {
    if (!pickerImageMode) return
    if (generationMode !== pickerImageMode) { setGenerationMode(pickerImageMode); setAspectRatio('') }
    if (framePicker === 'first_frame') setFirstFrameId(id => id === option.id ? '' : option.id)
    else if (framePicker === 'last_frame') setLastFrameId(id => id === option.id ? '' : option.id)
    else if (pickerImageMode === 'first' || pickerImageMode === 'first-last' && !firstFrame) setFirstFrameId(option.id)
    else if (pickerImageMode === 'last' || pickerImageMode === 'first-last') setLastFrameId(option.id)
    else setReferenceIds(ids => ids.includes(option.id) ? ids.filter(id => id !== option.id) : ids.length < maxReferences ? [...ids, option.id] : ids)
    setFramePicker(undefined)
  }
  const selectMode = (mode: ComposerMode) => {
    setGenerationMode(mode)
    setAspectRatio('')
    setFramePicker(undefined)
    setMaterialIssue(undefined)
  }
  const pickerTitle = material(framePicker === 'material' ? 'picker' : framePicker === 'first_frame' ? 'first' : 'last')
  const activeMediaSpecs = generationMode === 'reference' ? mediaSpecs : []
  const referenceTypes = activeMediaSpecs.map(spec => t(spec.role === 'reference_audio' ? 'canvasItem.audio' : 'canvasResults.video'))
  if (pickerImageMode && (pickerImageMode !== 'reference' || maxReferences > 0)) referenceTypes.unshift(t('canvasResults.image'))
  const selectionLabel = material('chooseTypes', { types: list.format([t('canvasItem.text'), ...referenceTypes]) })
  const selectionHint = referenceTypes.length ? material('referenceTypes', { types: list.format(referenceTypes) }) : material('scriptOnly')
  const materialPicker = <PopoverContent align="start" sideOffset={8} collisionAvoidance={{ side: 'flip', align: 'shift', fallbackAxisSide: 'none' }} className="design-video-frame-picker" finalFocus={() => focusPromptAfterPicker.current ? promptInput.current : true} aria-label={pickerTitle} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const options = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)')]
    const index = options.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : event.key === 'ArrowDown' ? (index + 1) % options.length : (index - 1 + options.length) % options.length
    options[next]?.focus()
  }}>
    <header className="design-video-material-header"><strong>{pickerTitle}</strong><span>{framePicker === 'material' ? selectionHint : material('imageHint')}</span></header>
    {materialError && <p className="design-video-material-error" role="alert">{materialError}</p>}
    <div className="design-video-material-list" role="listbox" aria-label={framePicker === 'material' ? selectionLabel : material('images')} aria-multiselectable={framePicker === 'material' || undefined}>
      {framePicker === 'material' && <div role="group" aria-label={material('textGroup')}>
        <div className="design-video-material-heading"><span>{t('canvasItem.text')}</span><small>{material('scriptCount', { total: textOptions.length })}</small></div>
        {textOptions.length ? textOptions.map(option => {
          const label = textMaterialLabel(option, material('untitled'))
          const selected = selectedTexts.some(text => text.id === option.id)
          return <button type="button" role="option" aria-label={label.title} aria-selected={selected} key={option.id} disabled={disabled || submitting || !option.content.trim()} title={`${label.title}\n${option.content}`} onClick={() => {
            const next = selected ? selectedTexts.filter(text => text.id !== option.id) : [...selectedTexts, { ...option }]
            const length = videoPromptWithTexts(prompt, next).length
            if (!selected && length > promptMaxCharacters) { setMaterialIssue({ length }); return }
            focusPromptAfterPicker.current = true
            setSelectedTexts(next)
            const timing = scriptGenerationDuration(next)
            if (timing.duration !== undefined && durationValues.includes(timing.duration)) setDuration(String(timing.duration))
            setMaterialIssue(undefined)
            setFramePicker(undefined)
            promptInput.current?.focus({ preventScroll: true })
          }}><span className="design-video-material-thumb"><MaterialIcon /></span><span className="design-video-material-copy"><strong>{label.title}</strong><small>{label.preview}</small></span><svg className="design-video-material-check" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m3 8 3 3 7-7" /></svg></button>
        }) : <p className="design-video-material-empty">{material('noText')}</p>}
      </div>}
      <div role="group" aria-label={material('imageGroup')}>
        <div className="design-video-material-heading"><span>{t('canvasResults.image')}</span><small>{material('imageCount', { total: frameOptions.length })}</small></div>
        {framePicker === 'material' && !imageComposerMode && <p className="design-video-material-empty">{material('unsupported')}</p>}
        {frameOptions.length ? frameOptions.map(option => <button type="button" role="option" aria-label={option.title} title={option.title} aria-selected={framePicker === 'first_frame' ? firstFrameId === option.id : framePicker === 'last_frame' ? lastFrameId === option.id : generationMode === 'reference' ? referenceIds.includes(option.id) : firstFrameId === option.id || lastFrameId === option.id} key={option.id} disabled={disabled || submitting || !pickerImageMode || pickerImageMode === 'reference' && (referenceFrames.length >= maxReferences || referenceCount >= MAX_VIDEO_REFERENCES) && !referenceIds.includes(option.id)} onClick={() => selectImage(option)}><MaterialThumb sessionId={sessionId} sourcePath={option.sourcePath} /><span className="design-video-material-copy"><strong>{option.title}</strong></span><svg className="design-video-material-check" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m3 8 3 3 7-7" /></svg></button>) : <p className="design-video-material-empty">{material('noImage')}</p>}
      </div>
      {activeMediaSpecs.map(spec => {
        const role = spec.role as VideoMediaOption['role']
        const options = mediaOptions.filter(option => option.role === role)
        const count = selectedMedia.filter(option => option.role === role).length
        return <div role="group" aria-label={material(MEDIA_ROLE_KEYS[role])} key={role}>
          <div className="design-video-material-heading"><span>{material(MEDIA_ROLE_KEYS[role])}</span><small><bdi>{number.format(count)} / {number.format(spec.max_count)}</bdi></small></div>
          {options.length ? options.map(option => <button type="button" role="option" key={option.id} aria-label={option.title} aria-selected={mediaIds.includes(option.id)} disabled={disabled || submitting || !mediaIds.includes(option.id) && (count >= spec.max_count || referenceCount >= MAX_VIDEO_REFERENCES)} onClick={() => { if (mediaIds.includes(option.id)) removeMedia(option.id); else setMediaIds(ids => [...ids, option.id]); setFramePicker(undefined) }}><span className="design-video-material-thumb">{t(role === 'reference_audio' ? 'canvasItem.audio' : 'canvasResults.video')}</span><span className="design-video-material-copy"><strong>{option.title}</strong></span></button>) : <p className="design-video-material-empty">{material(role === 'reference_audio' ? 'noAudio' : 'noVideo')}</p>}
        </div>
      })}
    </div>
  </PopoverContent>
  const addMaterial = <Popover open={framePicker === 'material'} onOpenChange={open => changePicker('material', open)}>
    <PopoverTrigger render={<Button type="button" variant="ghost" size="icon-xs" className="design-video-add composer-tool composer-attachment" aria-label={t('videoEdit.generation.add')} title={selectionLabel} disabled={disabled || submitting} />}><HugeiconsIcon icon={PlusSignIcon} size={14} strokeWidth={1.8} className="composer-attachment-icon" aria-hidden="true" /></PopoverTrigger>
    {framePicker === 'material' && materialPicker}
  </Popover>
  return <div className="conversation-composer" data-canvas-layout><form className={'composer-frame design-video-composer' + (expanded ? ' is-expanded' : '')} aria-label={t(node.source ? 'videoEdit.generation.regenerate' : 'videoEdit.generation.generate')} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => {
    if (event.key === 'Escape' && framePicker) { event.preventDefault(); event.stopPropagation(); setFramePicker(undefined) }
  }} onSubmit={event => {
    event.preventDefault()
    if (!promptReady || promptTooLong || scriptErrors.length || !onSubmit || submitting || disabled || !videoModel || !framesReady) return
    setSubmitting(true)
    const parameters: VideoGenerationParameters = {
      ...(videoModel ? { model: videoModel.id } : {}),
      ...(selectedAspectRatioValue ? { aspectRatio: selectedAspectRatioValue } : {}),
      ...(selectedResolution ? { resolution: selectedResolution } : {}),
      ...(durationConstraint ? { durationSeconds: selectedDuration } : {}),
      ...(supportsAudio ? { generateAudio: selectedAudio } : {}),
      ...(seedDefinition && seedNumber !== undefined ? { seed: seedNumber } : {}),
    }
    void Promise.resolve().then(() => onSubmit(generationPrompt, parameters, generation)).then(() => { setPrompt(''); setSelectedTexts([]) }).catch(() => {}).finally(() => setSubmitting(false))
  }}>
    <div className="design-video-composer-body">
      <div className={'design-video-frame-slots' + (generationMode === 'text' ? ' is-text-mode' : '')}>
        {addMaterial}
        {(frameSlots.length > 0 || selectedMedia.length > 0 || referenceFrames.length > 0 || selectedTexts.length > 0) && <div className="composer-attachments attachment-grid" aria-label={t('videoEdit.generation.attachments')}>
        {frameSlots.map(role => {
          const first = role === 'first_frame'
          const label = t(first ? 'videoEdit.generation.first' : 'videoEdit.generation.last')
          const selected = role === 'first_frame' ? firstFrame : lastFrame
          return <Popover key={role} open={framePicker === role} onOpenChange={open => changePicker(role, open)}><PopoverTrigger render={<button type="button" className={'design-video-frame-slot attachment-card' + (selected ? ' has-frame' : '')} aria-label={material(first ? 'configureFirst' : 'configureLast')} title={selected?.title} disabled={disabled || submitting} />}>
            <span className="attachment-card-preview">{selected ? <FrameThumb sessionId={sessionId} sourcePath={selected.sourcePath} /> : <MaterialIcon image />}</span>
            <span className="attachment-card-title">{selected ? <>{label} · <bdi>{selected.title}</bdi></> : material(first ? 'addFirst' : 'addLast')}</span>
          </PopoverTrigger>{framePicker === role && materialPicker}</Popover>
        })}
        {generationMode === 'reference' && selectedMedia.map(option => {
          const options = videoReferenceOptions[option.id]
          return <span className="design-video-text-attachment attachment-card" key={option.id} title={option.title}>
            <span className="attachment-card-preview"><FileTypeIcon path={option.sourcePath} size={16} variant="attachment" /></span>
            {supportsVideoReferenceOptions && option.role === 'reference_video' ? <Popover open={videoReferenceId === option.id} onOpenChange={open => { setVideoReferenceId(open ? option.id : undefined); if (open) { setSettingsOpen(false); setModelOpen(false); setFramePicker(undefined) } }}>
              <PopoverTrigger render={<button type="button" className="design-video-reference-trigger attachment-card-content" aria-label={material('configureVideo', { title: option.title })} title={material('optionsHint')} disabled={disabled || submitting} />}><span className="attachment-card-title">{material('videoRef')} · <bdi>{option.title}</bdi></span><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true"><path d="m5 6 3 3 3-3" /></svg></PopoverTrigger>
              {videoReferenceId === option.id && <PopoverContent align="start" sideOffset={8} className="design-video-reference-settings" aria-label={material('videoOptions', { title: option.title })} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation() }}>
                <label><span>{material('startSeconds')}</span><input type="number" min={0} step="any" placeholder={material('defaultValue')} aria-label={material('startLabel', { title: option.title })} value={options?.startSeconds ?? ''} aria-invalid={Boolean(options?.invalidStart || options?.startSeconds?.trim() && (!Number.isFinite(Number(options.startSeconds)) || Number(options.startSeconds) < 0))} disabled={disabled || submitting} onChange={event => setVideoReferenceOptions(values => ({ ...values, [option.id]: { ...values[option.id], startSeconds: event.target.value, invalidStart: event.target.validity.badInput } }))} /></label>
                <div><span>{material('sound')}</span><Select value={options?.requireAudio === undefined ? 'default' : String(options.requireAudio)} disabled={disabled || submitting} onValueChange={value => { if (value !== null) setVideoReferenceOptions(values => ({ ...values, [option.id]: { ...values[option.id], requireAudio: value === 'default' ? undefined : value === 'true' } })) }}>
                  <SelectTrigger className="canvas-select-trigger" size="sm" aria-label={material('soundLabel', { title: option.title })}><SelectValue>{material(options?.requireAudio === undefined ? 'defaultValue' : options.requireAudio ? 'useAudio' : 'ignoreAudio')}</SelectValue></SelectTrigger>
                  <SelectContent className="canvas-select-menu design-video-reference-menu" positionerClassName="canvas-select-positioner" align="start" alignItemWithTrigger={false} sideOffset={5} onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}><SelectItem className="canvas-select-item" value="default">{material('defaultValue')}</SelectItem><SelectItem className="canvas-select-item" value="true">{material('useAudio')}</SelectItem><SelectItem className="canvas-select-item" value="false">{material('ignoreAudio')}</SelectItem></SelectContent>
                </Select></div>
              </PopoverContent>}
            </Popover> : <span className="attachment-card-title">{material(MEDIA_ROLE_KEYS[option.role])} · <bdi>{option.title}</bdi></span>}
            <button type="button" className="attachment-card-action" aria-label={material(option.role === 'reference_audio' ? 'removeAudio' : 'removeVideo', { title: option.title })} disabled={disabled || submitting} onClick={() => removeMedia(option.id)}>×</button>
          </span>
        })}
        {generationMode === 'reference' && referenceFrames.map(frame => <button type="button" className="design-video-frame-slot has-frame attachment-card" aria-label={material('removeImage', { title: frame.title })} title={frame.title} key={frame.id} disabled={disabled || submitting} onClick={() => setReferenceIds(ids => ids.filter(id => id !== frame.id))}>
          <span className="attachment-card-preview"><FrameThumb sessionId={sessionId} sourcePath={frame.sourcePath} /></span>
          <span className="attachment-card-title">{frame.title}</span><span className="attachment-card-action" aria-hidden="true">×</span>
        </button>)}
        {selectedTexts.map(text => {
          const label = textMaterialLabel(text, material('untitled'))
          return <span className="design-video-text-attachment attachment-card" key={text.id} title={`${label.title}\n${text.content}`}>
            <span className="attachment-card-preview"><MaterialIcon /></span><span className="attachment-card-title">{label.title}</span>
            <button type="button" className="attachment-card-action" aria-label={material('removeText', { title: label.title })} disabled={disabled || submitting} onClick={() => { setSelectedTexts(texts => texts.filter(item => item.id !== text.id)); setMaterialIssue(undefined) }}><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" /></svg></button>
          </span>
        })}
        </div>}
      </div>
      <Button type="button" variant="ghost" size="icon-sm" className="design-video-expand" aria-label={t(expanded ? 'composer.collapseInput' : 'composer.expandInput')} title={t(expanded ? 'composer.collapseInput' : 'composer.expandInput')} onClick={() => setExpanded(value => !value)}>
        <HugeiconsIcon icon={expanded ? Minimize01Icon : Maximize01Icon} size={14} strokeWidth={1.6} aria-hidden="true" />
      </Button>
      <textarea ref={promptInput} aria-label={t('videoEdit.generation.describe')} maxLength={promptMaxCharacters} rows={6} placeholder={t(selectedTexts.length ? 'videoEdit.generation.supplement' : 'videoEdit.generation.placeholder')} value={prompt} disabled={disabled || submitting} onChange={event => setPrompt(event.target.value)} onKeyDown={submitOnEnter} />
      <div className="design-video-composer-meta">
        <button type="button" onClick={copyNodeId}>{t('videoEdit.generation.copyId')}</button>
        <span className="design-video-copy-icon" aria-hidden="true" />
        <span className="design-video-text-icon" aria-hidden="true">T</span>
        <span title={t('videoEdit.generation.length')}><bdi>{number.format(generationPrompt.length)} / {number.format(promptMaxCharacters)}</bdi></span>
      </div>
    </div>
    {scriptReferences.declared && <div className="design-video-reference-summary"><button type="button" disabled={disabled || submitting} onClick={matchScriptReferences}>{bindingMessage('match')}</button><span>{referenceErrors.length ? bindingMessage('incomplete') : bindingMessage('matched', { total: scriptReferences.bindings.length })}</span></div>}
    {(scriptErrors.length > 0 || materialError) && !framePicker && <p className="design-video-material-error" role="alert">{materialError || scriptErrors.join('\n')}</p>}
    {promptTooLong && <p className="design-video-material-error" role="alert">{t('videoEdit.generation.tooLong', { length: generationPrompt.length, max: promptMaxCharacters })}</p>}
    {modelOpen && canChooseModel && <section ref={modelPanel} className="design-video-model-picker-popover" role="dialog" aria-label={t('videoEdit.generation.chooseModel')}><div className="design-video-model-options">{videoModels.map(model => {
      const active = videoModel?.id === model.id
      return <button type="button" key={model.id} className={active ? 'is-selected' : undefined} aria-pressed={active} onClick={() => selectVideoModel(model)}>{model.display_name}{active && MODEL_CHECK}</button>
    })}</div></section>}
    {settingsOpen && <section ref={settingsPanel} className="design-video-settings" role="dialog" aria-label={t('videoEdit.generation.settings')}>
      {tabModes.length > 0 && <span className="design-video-settings-label">{t('videoEdit.generation.mode')}</span>}
      {tabModes.length > 0 && <SlidingTrack className="design-video-mode-tabs" role="tablist" aria-label={t('videoEdit.generation.mode')}>
        {tabModes.map(mode => <button type="button" role="tab" aria-selected={generationMode === mode || mode === frameTabMode && isKeyframeMode} key={mode} disabled={disabled || submitting} onClick={() => selectMode(mode)}>{t(`videoEdit.generation.${mode}`)}</button>)}
      </SlidingTrack>}
      {generationMode === 'reference' && <div className="design-video-reference-limits" aria-label={t('videoEdit.generation.referenceLimits')}><span>{t('canvasResults.image')} <bdi>{number.format(referenceFrames.length)}/{number.format(maxReferences)}</bdi></span>{mediaSpecs.map(spec => <span key={spec.role}>{t(spec.role === 'reference_audio' ? 'canvasItem.audio' : 'canvasResults.video')} <bdi>{number.format(selectedMedia.filter(option => option.role === spec.role).length)}/{number.format(spec.max_count)}</bdi></span>)}</div>}
      <span className="design-video-settings-label">{t('videoEdit.generation.ratio')}</span>
      <div className="design-video-ratio-grid">
        {ratioValues.map(value => <button type="button" key={value} className={selectedAspectRatioValue === value ? 'is-selected' : undefined} aria-pressed={selectedAspectRatioValue === value} onClick={() => { setAspectRatio(value); void onAspectRatioChange?.(value) }}>
          <span className="design-video-ratio-preview" data-ratio={value} aria-hidden="true" />
          <bdi>{value === 'adaptive' ? t('videoEdit.generation.adaptive') : value}</bdi>
        </button>)}
        {!ratioValues.length && <span role="status">{t('videoEdit.generation.unsupported')}</span>}
      </div>
      {supportsAudio && <div className="design-video-resolution-options"><button type="button" role="switch" aria-label={t('videoEdit.generation.audio')} aria-checked={selectedAudio} className={selectedAudio ? 'is-selected' : undefined} onClick={() => setGenerateAudio(!selectedAudio)}>{t(selectedAudio ? 'videoEdit.generation.audioOn' : 'videoEdit.generation.audioOff')}</button></div>}
      <span className="design-video-settings-label">{t('videoEdit.generation.resolution')}</span>
      <div className="design-video-resolution-options">
        {resolutionValues.map(value => <button type="button" key={value} className={selectedResolution === value ? 'is-selected' : undefined} aria-pressed={selectedResolution === value} onClick={() => setResolution(value)}>{value}</button>)}
      </div>
      <div className="design-video-duration-heading"><span className="design-video-settings-label">{t('videoEdit.generation.duration')}</span><div><button type="button" aria-label={t('videoEdit.generation.shorter')} disabled={selectedDuration <= durationMin} onClick={() => setDuration(String(durationValues[Math.max(0, durationIndex - 1)] ?? durationMin))}>−</button><strong>{seconds.format(selectedDuration)}</strong><button type="button" aria-label={t('videoEdit.generation.longer')} disabled={selectedDuration >= durationMax} onClick={() => setDuration(String(durationValues[Math.min(durationValues.length - 1, durationIndex + 1)] ?? durationMax))}>＋</button></div></div>
      <input className="design-video-duration-range" aria-label={t('videoEdit.generation.videoDuration')} aria-valuetext={seconds.format(selectedDuration)} type="range" min={durationMin} max={durationMax} step={durationStep} value={selectedDuration} onChange={event => setDuration(event.target.value)} style={{ '--video-duration-progress': `${durationMax === durationMin ? 100 : (selectedDuration - durationMin) / (durationMax - durationMin) * 100}%` } as CSSProperties} />
      <div className="design-video-duration-scale" aria-hidden="true"><span>{seconds.format(durationMin)}</span><span>{seconds.format(Math.round((durationMin + durationMax) / 2))}</span><span>{seconds.format(durationMax)}</span></div>
      {seedDefinition && <details className="design-video-seed"><summary>{t('videoEdit.generation.seed')}</summary><input aria-label={t('videoEdit.generation.seed')} type="number" step={seedConstraint?.step ?? 1} min={seedConstraint?.min} max={seedConstraint?.max} placeholder={t('videoEdit.generation.random')} title={t('videoEdit.generation.seedHint')} value={seedValue} disabled={disabled || submitting} onChange={event => setSeed(event.target.value)} /></details>}
    </section>}
    <div className="design-video-composer-controls">
      {videoModels.length > 0 && <>
        {canChooseModel ? <button ref={modelTrigger} type="button" className="design-video-model" title={t('videoEdit.generation.changeModel', { model: videoModelName })} aria-label={t('videoEdit.generation.activeModel', { model: videoModelName })} aria-expanded={modelOpen} onClick={() => { setModelOpen(value => !value); setSettingsOpen(false); setFramePicker(undefined); setVideoReferenceId(undefined) }}>
          {MODEL_ICON}
          <span>{videoModelName}</span>
        </button> : <span className="design-video-model" title={videoModelName}>
          {MODEL_ICON}
          <span>{videoModelName}</span>
        </span>}
        <span className="design-video-divider" aria-hidden="true" />
      </>}
      <button ref={settingsTrigger} type="button" className="design-video-settings-trigger" aria-label={t('videoEdit.generation.summary', { mode: t(`videoEdit.generation.${generationMode}`), ratio: selectedAspectRatio, resolution: selectedResolution || t('videoEdit.generation.unavailable'), time: seconds.format(selectedDuration) })} aria-expanded={settingsOpen} onClick={() => { setSettingsOpen(value => !value); setModelOpen(false); setFramePicker(undefined); setVideoReferenceId(undefined) }}>
        <span>{t(`videoEdit.generation.${generationMode}`)}</span>
        <span className="is-ratio"><span className="design-video-ratio-icon" aria-hidden="true" />{selectedAspectRatio}</span>
        <span>{selectedResolution}</span>
        <span className="is-duration"><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.2" /><path d="M8 4.8V8l2.2 1.3" /></svg>{seconds.format(selectedDuration)}</span>
      </button>
      <span className="design-video-control-spacer" />
      {submitting && <span className="design-video-submit-status" role="status">{t('videoEdit.generation.creating')}</span>}
      <Button type="submit" size="icon-sm" className="composer-send" aria-label={t(node.source ? 'videoEdit.generation.regenerate' : 'videoEdit.generation.generate')} disabled={disabled || submitting || !promptReady || promptTooLong || scriptErrors.length > 0 || !onSubmit || !videoModel || !framesReady}>{submitting ? '…' : <HugeiconsIcon icon={ArrowUp02Icon} size={19} strokeWidth={2} aria-hidden="true" />}</Button>
    </div>
  </form></div>
}
