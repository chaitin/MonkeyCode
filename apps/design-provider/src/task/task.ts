import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DESIGN_AGENT_TOOL_ALLOWLIST, DESIGN_CANVAS_TOOLS, DESIGN_TYPES, type DesignResourceRef, type DesignTaskSelection, type DesignTaskState } from '@monkeyai/protocol'
import { RequestError } from '@agentclientprotocol/sdk'
import { CanvasStore } from '../canvas/store.ts'
import type { DesignContext } from '../sessions.ts'
import { materializeDesignSystem, materializeVisualStyle, type PreparedDesignResource } from '../catalog/design-resources.ts'
import { templateInstructions, type PreparedDesignTemplate } from './template.ts'

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** 风格卡片选择发生在任务文件写完之后，必须回写上下文，后续轮次才能读到所选风格。 */
export function persistDesignStyleDecision(cwd: string, design: DesignTaskState, decision: 'selected' | 'skipped', styleRef: DesignResourceRef | null) {
  const dir = join(cwd, design.localDesignPath)
  const resource = styleRef ? materializeVisualStyle(dir, styleRef) : null
  const contextPath = join(dir, 'design-context.json')
  const context = JSON.parse(readFileSync(contextPath, 'utf8'))
  if (isRecord(context)) {
    context.styleDecision = decision
    context.styleRef = styleRef
    context.styleResources = resource
    writeFileSync(contextPath, JSON.stringify(context, null, 2) + '\n', { mode: 0o600 })
  }
  const taskPath = join(dir, 'DESIGN_TASK.md')
  const reference = styleRef && resource
    ? visualStyleInstruction(design.localDesignPath, styleRef, resource)
    : '- Visual style reference: none.'
  writeFileSync(taskPath, readFileSync(taskPath, 'utf8').replace(/^- Visual style reference:.*$/m, reference), { mode: 0o600 })
}

function visualStyleInstruction(localDesignPath: string, ref: DesignResourceRef, resource: PreparedDesignResource): string {
  return `- Visual style reference: \`${ref.id}\` at \`${ref.version}\`. Read \`${localDesignPath}/${resource.path}/STYLE.md\` before designing and turn it into concrete project rules in \`DESIGN.md\`. This is a binding local visual constraint, not a template reference.`
}

function designSystemInstruction(localDesignPath: string, ref: DesignResourceRef, resource: PreparedDesignResource): string {
  return `- Design System reference: \`${ref.id}\` at \`${ref.version}\`. Read and apply the complete package in \`${localDesignPath}/${resource.path}/\`: \`DESIGN.md\` is the brand contract, \`tokens.css\` supplies concrete tokens, and \`components.html\` supplies component patterns.`
}

export function resourceRef(value: unknown, kind: DesignResourceRef['kind']): DesignResourceRef | null {
  if (value === null) return null
  if (!isRecord(value) || value.kind !== kind || typeof value.id !== 'string' || !value.id || typeof value.version !== 'string' || !value.version || typeof value.digest !== 'string' || !value.digest)
    throw RequestError.invalidParams({ reason: `invalid_${kind.replace('-', '_')}_ref` })
  return { kind, id: value.id, version: value.version, digest: value.digest }
}

/** Validate client-owned routing metadata. Natural-language prompts never enter this function. */
export function designSelection(value: unknown): DesignTaskSelection | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value) || !DESIGN_TYPES.includes(value.designType as never)) throw RequestError.invalidParams({ reason: 'invalid_design_type' })
  if (value.designTypeSource !== 'user') throw RequestError.invalidParams({ reason: 'design_type_must_be_user_selected' })
  if (!Object.hasOwn(value, 'templateRef') || !Object.hasOwn(value, 'designSystemRef') || !Object.hasOwn(value, 'mediaModelId')) throw RequestError.invalidParams({ reason: 'design_refs_must_be_explicit' })
  if (value.mediaModelId !== null && (typeof value.mediaModelId !== 'string' || !value.mediaModelId.trim())) throw RequestError.invalidParams({ reason: 'invalid_media_model' })
  // MVP renders prototype and generated-image nodes on the same local canvas.
  if (value.designType !== 'prototype' && value.designType !== 'image' && value.designType !== 'slide_deck') throw RequestError.invalidParams({ reason: 'design_type_not_available' })
  return {
    designType: value.designType,
    designTypeSource: 'user',
    ...(typeof value.initialArtifactType === 'string' && value.initialArtifactType.trim() ? { initialArtifactType: value.initialArtifactType.trim() } : {}),
    templateRef: resourceRef(value.templateRef, 'template'),
    designSystemRef: resourceRef(value.designSystemRef, 'design-system'),
    ...(Object.hasOwn(value, 'styleRef') ? { styleRef: resourceRef(value.styleRef, 'style') } : {}),
    mediaModelId: value.mediaModelId === null ? null : value.mediaModelId,
  }
}

const PROVIDER_UNAVAILABLE: DesignTaskState['provider'] = { status: 'unavailable', message: 'OhMyDesign Host API is not available in this client build. Local design files remain usable, but catalog, snapshot, checkpoint, and release operations are disabled.' }

/** 界面看到的设计状态：创建时的选择（runtime 存的负载）加上之后的风格选择（design-context.json） */
export function designState(context: DesignContext): DesignTaskState {
  const { payload } = context
  let styleDecision = payload.styleDecision, styleRef = payload.styleRef
  if (payload.localDesignPath) {
    try {
      const saved = JSON.parse(readFileSync(join(context.cwd, payload.localDesignPath, 'design-context.json'), 'utf8')) as Record<string, unknown>
      if (saved.styleDecision === 'selected' || saved.styleDecision === 'skipped') styleDecision = saved.styleDecision
      if (Object.hasOwn(saved, 'styleRef')) styleRef = isRecord(saved.styleRef) ? saved.styleRef as unknown as DesignResourceRef : null
    } catch { /* 文件缺失时只用负载 */ }
  }
  return {
    designType: payload.designType ?? 'prototype',
    designTypeSource: 'user',
    ...(payload.initialArtifactType ? { initialArtifactType: payload.initialArtifactType } : {}),
    templateRef: payload.templateRef ?? null,
    designSystemRef: payload.designSystemRef ?? null,
    ...(styleRef === undefined ? {} : { styleRef }),
    mediaModelId: payload.mediaModelId ?? null,
    ...(styleDecision ? { styleDecision } : {}),
    phase: 'BRIEFING',
    designSessionId: context.sessionId,
    ...(payload.canvasId ? { canvasId: payload.canvasId } : {}),
    localDesignPath: payload.localDesignPath ?? '',
    snapshot: { localVersion: 0, remoteVersion: 0, status: 'local' },
    provider: PROVIDER_UNAVAILABLE,
  }
}

export function initializeDesignTask(cwd: string, sessionId: string, selection: DesignTaskSelection, canvasStore = new CanvasStore(), template?: PreparedDesignTemplate): DesignTaskState {
  const canvasId = randomUUID()
  const localDesignPath = `.monkeyai/design/${canvasId}`
  const target = join(cwd, '.monkeyai', 'design', canvasId)
  canvasStore.create(cwd, { id: canvasId, title: 'Untitled design' })
  const state: DesignTaskState = {
    ...selection,
    ...(selection.styleRef ? { styleDecision: 'selected' as const } : {}),
    phase: 'BRIEFING',
    designSessionId: sessionId,
    canvasId,
    localDesignPath,
    snapshot: { localVersion: 0, remoteVersion: 0, status: 'local' },
    provider: PROVIDER_UNAVAILABLE,
  }
  const styleResources = state.styleRef ? materializeVisualStyle(target, state.styleRef) : null
  const designSystemResources = state.designSystemRef ? materializeDesignSystem(target, state.designSystemRef) : null
  writeFileSync(join(target, 'design-context.json'), JSON.stringify({
    schemaVersion: 1,
    designSessionId: state.designSessionId,
    canvasId: state.canvasId,
    designType: state.designType,
    designTypeSource: state.designTypeSource,
    ...(state.initialArtifactType ? { initialArtifactType: state.initialArtifactType } : {}),
    templateRef: state.templateRef,
    ...(template ? { templateResources: template } : {}),
    designSystemRef: state.designSystemRef,
    designSystemResources,
    styleRef: state.styleRef ?? null,
    styleDecision: state.styleDecision ?? null,
    styleResources,
    mediaModelId: state.mediaModelId,
    agentToolAllowlist: DESIGN_AGENT_TOOL_ALLOWLIST,
    canvasToolAllowlist: DESIGN_CANVAS_TOOLS,
  }, null, 2) + '\n', { mode: 0o600 })
  writeFileSync(join(target, 'DESIGN_TASK.md'), `# MonkeyAI Design Task

- The user explicitly selected design capability \`${state.designType}\` for the first turn${state.initialArtifactType ? ` and initial artifact \`${state.initialArtifactType}\`` : ''}. The initial artifact is the first-turn deliverable, not a media subtype: if it is \`image\`, this is direct image generation, not a design workflow. Load the \`image-generation\` skill and deliver one editable image node by calling \`media_generate_image\`, then passing the returned \`source_path\` to \`canvas_create_image\`. Do not load \`canvas-workflow\`, and do not run poster layering, logo exploration, jury review, vectorization, or HTML wrapping. If the user message is already a complete image prompt, pass it through unchanged. On later turns, switch only when the user explicitly asks for a poster, logo, or another artifact. If it is \`logo\`, use the logo workflow: follow a user-specified style or requested reference image directly; otherwise use design_catalog_logo_batch to draw four unused templates at random from the Logo secondary category (20 free entries), passing every previously shown template ID as exclude_ids on reroll; do not use semantic search. If the category API fails, yields fewer than four full prompts, or has fewer than four unused entries, fall back automatically to six distinct brand-led directions; wait for selection or reroll. Never deliver a single generic image as a final vector logo. Treat first-turn text describing icons, illustration, or signage as logo concept input rather than changing the selected route. A provided reference image adds analysis within the logo workflow; without it, skip that step. If logo-critical brand details are missing, ask instead of generating an unrelated image.
- For an initial \`logo\` task, before any media generation or vectorization, load the \`canvas-workflow\` skill with Skill, select its \`logo\` route with Workflow, and advance that route. Do not bypass it merely because the user pasted a complete image prompt or chose a homepage template. Within the logo route, if the user's complete prompt already specifies the desired target Logo and has no old brand to replace, and the entire current user message consists only of that prompt, call media_generate_user_prompt so the media service supplies the exact user message; do not write prompt yourself, paraphrase, translate, simplify, or add geometric/negative instructions. If the message includes instructions around a quoted prompt, do not send the entire message as the image prompt; clarify the prompt boundary or use the old-brand style-reference route when applicable. Only when the text describes an old-brand style reference should you preserve it as a quoted reference and add separate target-brand instructions; never invent a new subtitle or reuse old-industry metaphors as anatomy. First inspect the generated bitmap; only vectorize when its visual design is suitable.
- On later turns, keep the current artifact when the user is only editing it. If the user clearly requests a new artifact type, dynamically switch the active route for that request; do not force the old route.
- If the requested artifact has no dedicated workflow, preserve its name and use the closest supported create workflow only after telling the user that it is a fallback.
- Template reference: ${state.templateRef ? `\`${state.templateRef.id}\` at \`${state.templateRef.version}\`` : 'none; this does not prevent the logo workflow from searching the catalog when the user has not specified a direction; do not require a manual template selection'}.
${state.styleRef && styleResources ? visualStyleInstruction(state.localDesignPath, state.styleRef, styleResources) : '- Visual style reference: none.'}
${state.designSystemRef && designSystemResources ? designSystemInstruction(state.localDesignPath, state.designSystemRef, designSystemResources) : '- Design System reference: none.'}
- For a web prototype, first gather the essential requirements (purpose, audience, core pages and interactions). Ask only questions whose answers would materially affect the result. If no style was selected in task creation, after requirements are sufficiently clear, say exactly "请先选择一个设计风格" in your reply to reveal the in-chat card and STOP this turn. Do not create HTML, generate images, or continue work until the user chooses a style or explicitly delegates the visual direction via the card. If the request already describes a style in words, the user can delegate the catalog choice and you must honor their described direction. The Host rejects the first HTML node until the user's decision is recorded; never ask after building a prototype. The catalog design-system entry provides metadata and a palette only, not imported component code or a token package; do not claim to have imported those assets. A design system is optional and never blocks creation. Once the user selects or skips, summarize the brief and proceed. Never suggest a template unless explicitly requested.
- Media tools automatically use the current default media model from client settings. Do not pass a \`model\` argument; changing the default takes effect on the next tool call.
- The canvas document at \`${state.localDesignPath}/canvas.json\` is Host-owned. Never edit it directly.
- ${state.designType === 'slide_deck' ? 'For slide decks, before creating any slide or presentation file, call Skill with the exact name `ppt-designer` and wait for it to load successfully; do not use Bash, find, grep, Glob, ToolSearch, or any local filesystem scan to locate this skill. Never infer, search for, or construct `skill_root` yourself: use only the skill root supplied by the successful Skill result. Do not read or execute any ppt-designer file, including `pick_layout.mjs`, before Skill succeeds. Then follow the loaded skill to create a real .pptx file in the workspace as the deliverable. Do not load `canvas-workflow` to author the deck. If a template bundle was downloaded, read it first and use its layouts, styles, assets, and any included .pptx as the starting point inside `ppt-designer`; a template does not replace that skill. Before asking the user to approve a sample slide, create a real HTML slide with canvas_create_html and a unique 1-based slide_index, write the returned artifact_path/index.html, import any independent visual assets with canvas_add_artifact_asset, then call canvas_commit_html and canvas_capture_preview for that node. An empty HTML node, a local file path, or a chat description is not an approved sample. After approval, create and commit each remaining HTML slide as soon as it is ready, so users see pages incrementally. The cover is slide_index 1 and slide_index is the sole page order. These committed HTML artifacts are the authoritative input for editable PPTX export; Media MCP may produce separate illustration assets but must not generate entire image-based slides or text.' : 'Create HTML nodes with `canvas_create_html`, import workspace images with `canvas_add_artifact_asset`, write only to its returned `artifact_path`, then call `canvas_commit_html`.'}
- A webpage prototype preview is the page itself, not a video player. Never set \`controls\`. Do not use the catalog preview.mp4 as the hero or background; use the media URLs specified by the template skill. Follow that skill's playback rules instead of adding a play button.
- ${state.designType === 'slide_deck' ? 'This session is a PPTX task, not a poster. Load the `ppt-designer` skill with Skill and follow it. Do not load `canvas-workflow` or stay on its `create` route. A selected template does not replace `ppt-designer`. Before the style card, writing `research.md`, or creating any slide, call the already loaded `mcp__monkeyai_browser__browser_research` once and wait for it to finish. It opens Baidu in the canvas built-in browser by itself. The tool opens each source page in the built-in browser and returns its body as `page.text`. Use that text. Never use curl, wget, WebFetch, or a shell request to download web pages. Do not also call browser_navigate, browser_snapshot, browser_tabs, canvas preview, or the workspace sidebar browser in that same turn; those control a different browser or the same page and will fail or overwrite the search. Do not stop for style before that search returns. After the search returns, if no style decision is recorded, say exactly "请先选择一个设计风格" and STOP this turn. That sentence reveals the in-chat design-style recommendation card. Do not ask the user to confirm a visual direction, and do not call AskUserQuestion for style or for "沿用当前视觉方向". The Host rejects the first HTML slide until the user selects or skips a style. If the request already describes a style, the user can skip the catalog and you must honor that description. Before writing `research.md` or any outline, search the public topic in the same turn. If `mcp__monkeyai_browser__browser_research` is already loaded, run one parallel search round with 5 separate focused queries, never one concatenated keyword list: (1) the exact named company/product and official overview, (2) the exact named company/product and product/brand facts, (3) industry definition/background, (4) evidence/statistics and public cases, and (5) trends/policy/risks. Preserve the user’s language and put exact company/product names in quotes; at least two queries must name the company/product directly. Its output is search-snippet candidates only. For each angle, select the two most relevant non-duplicate URLs and call `WebFetch` on those original pages in parallel before using any facts or writing `research.md`; never treat a search snippet as evidence. `WebSearch` is also acceptable when it is already callable, but it must follow the same 5-angle, 2-sources-per-angle, mandatory `WebFetch` verification steps. If a query would contain more than 12 whitespace-delimited words, split it into another focused query instead. ToolSearch, local skill lookup, and memory are not web research. A private company or unpublished client does not skip public industry, policy, or case research. Skip search only when the user requires provided materials only, or every claim is an unpublished internal fact. If neither search tool is loaded, record the evidence gap and do not invent sources or claim a search happened. Do not select the `poster` route, do not generate a poster background, do not pass `include_node_ids` to `canvas_capture_preview`, and do not create a composite image. The Host rejects that call with `canvas_composite_not_allowed`.' : state.designType === 'prototype' ? 'This session is a web prototype task, not a poster. Load `canvas-workflow` and stay on its `create` route. Do not select the `poster` route, do not generate a poster background, do not pass `include_node_ids` to `canvas_capture_preview`, and do not create a composite image. The Host rejects that call with `canvas_composite_not_allowed`.' : 'Poster layering and `include_node_ids` are only for an explicit poster task on the `poster` route.'}
- Add workspace images with \`canvas_create_image\`; do not copy files into the canvas asset store yourself.
- Move, resize, update, reorder, or delete nodes only through Canvas tools: ${DESIGN_CANVAS_TOOLS.map(name => `\`${name}\``).join(', ')}.
- The Host owns previews, reviews, history, snapshots, checkpoints, and releases.
- After the task enters \`APPLICATION\`, stop editing design files and modify only the generated application workspace.
${template ? templateInstructions(template, state.designType) : ''}`, { mode: 0o600 })
  return state
}
