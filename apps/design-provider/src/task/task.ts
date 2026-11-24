// [INPUT]: 依赖任务选择、按引用解析的设计资源、命令预期修订、CanvasStore 和共享 atomicWrite。
// [OUTPUT]: 创建绑定原工作区的任务上下文。云电脑使用整图工具说明；桌面图片专项优先，海报/贺卡各自路由自动提供专项技能，image 仅兜底发现方法，共用 image-production 且不默认 HTML，保留完整评审；风格只追加到生图请求尾部。
// [POS]: 设计任务文件入口；创建时按引用落盘，空选择直接更新。取源与落盘失败均保留资源身份。已有上下文须先成功读取，资源准备后比较状态修订，更新原子替换并递增修订。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
import { canvasCommandContext } from '../canvas/command-context.ts'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { atomicWrite } from '../atomic-file.ts'
import { errorDetail } from '../errors.ts'
import { join, resolve } from 'node:path'
import { DESIGN_AGENT_TOOL_ALLOWLIST, DESIGN_CANVAS_TOOLS, DESIGN_TYPES, type DesignResourceRef, type DesignSourceKind, type DesignTaskSelection, type DesignTaskState } from '@monkeyai/protocol'
import { RequestError } from '@agentclientprotocol/sdk'
import { CanvasStore } from '../canvas/store.ts'
import type { DesignContext } from '../sessions.ts'
import { materializeDesignSystem, materializeVisualStyle, type PreparedDesignResource } from '../catalog/design-resources.ts'
import type { ResolveDesignResource } from '../catalog/bundled-resources.ts'
import type { DesignResourceClient } from '../catalog/resource-client.ts'
import { templateInstructions, type PreparedDesignTemplate } from './template.ts'

import { IMAGE_CANVAS } from '../image-profile.ts'

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

type TaskResources = DesignResourceClient | ResolveDesignResource

async function prepareSelectedResource(
  dir: string, ref: DesignResourceRef | null | undefined, resources: TaskResources | undefined,
  source: DesignSourceKind, materialize: typeof materializeVisualStyle,
) {
  if (!ref) return null
  if (!resources) throw new Error('design_resource_client_required')
  const target = typeof resources === 'function' ? await resources(ref) : { client: resources, source }
  return materialize(dir, ref, target.client, target.source)
}

/** 风格卡片选择发生在任务文件写完之后，必须回写上下文，后续轮次才能读到所选风格。 */
export async function persistDesignStyleDecision(cwd: string, design: DesignTaskState, decision: 'selected' | 'skipped', styleRef: DesignResourceRef | null, resources: TaskResources, source: DesignSourceKind = 'respub') {
  const dir = resolve(cwd, design.localDesignPath)
  const resource = await prepareSelectedResource(dir, styleRef, resources, source, materializeVisualStyle)
  const contextPath = join(dir, 'design-context.json')
  const context = JSON.parse(readFileSync(contextPath, 'utf8'))
  if (isRecord(context)) {
    const revision = Number(context.revision ?? 0)
    const expected = canvasCommandContext.getStore()?.expectedStateRevision
    if (!Number.isSafeInteger(revision) || revision < 0 || revision >= Number.MAX_SAFE_INTEGER) throw RequestError.invalidParams({ reason: 'design_state_corrupt' })
    if (expected !== undefined && expected !== revision) throw RequestError.invalidParams({ reason: 'design_state_revision_conflict', revision })
    context.revision = revision + 1
    context.styleDecision = decision
    context.styleRef = styleRef
    context.styleResources = resource
    atomicWrite(contextPath, JSON.stringify(context, null, 2) + '\n')
  }
  const taskPath = join(dir, 'DESIGN_TASK.md')
  const reference = styleRef && resource
    ? visualStyleInstruction(dir, styleRef, resource)
    : '- Visual style reference: none.'
  atomicWrite(taskPath, readFileSync(taskPath, 'utf8').replace(/^- Visual style reference:.*$/m, reference))
}

export async function persistDesignSystemSelection(cwd: string, design: DesignTaskState, designSystemRef: DesignResourceRef | null, resources: TaskResources, source: DesignSourceKind = 'respub') {
  const dir = resolve(cwd, design.localDesignPath)
  const resource = await prepareSelectedResource(dir, designSystemRef, resources, source, materializeDesignSystem)
  const contextPath = join(dir, 'design-context.json')
  const context = JSON.parse(readFileSync(contextPath, 'utf8'))
  if (isRecord(context)) {
    const revision = Number(context.revision ?? 0)
    const expected = canvasCommandContext.getStore()?.expectedStateRevision
    if (!Number.isSafeInteger(revision) || revision < 0 || revision >= Number.MAX_SAFE_INTEGER) throw RequestError.invalidParams({ reason: 'design_state_corrupt' })
    if (expected !== undefined && expected !== revision) throw RequestError.invalidParams({ reason: 'design_state_revision_conflict', revision })
    context.revision = revision + 1
    context.designSystemRef = designSystemRef
    context.designSystemResources = resource
    atomicWrite(contextPath, JSON.stringify(context, null, 2) + '\n')
  }
  const taskPath = join(dir, 'DESIGN_TASK.md')
  const reference = designSystemRef && resource
    ? designSystemInstruction(dir, designSystemRef, resource)
    : '- Design System reference: none.'
  atomicWrite(taskPath, readFileSync(taskPath, 'utf8').replace(/^- Design System reference:.*$/m, reference))
}

function visualStyleInstruction(localDesignPath: string, ref: DesignResourceRef, resource: PreparedDesignResource): string {
  return `- Visual style reference: \`${ref.id}\` at \`${ref.version}\`. Read \`${localDesignPath}/${resource.path}/STYLE.md\` before designing and turn it into concrete project rules in \`DESIGN.md\`. This is a binding local visual constraint, not a template reference.`
}

/** 只追加视觉数据，不把 STYLE.md 的文件操作约定发给图片模型，也不改写提示词前缀。 */
export function withImageVisualStyle(context: DesignContext, prompt: string): string {
  if (!context.payload.localDesignPath) return prompt
  const root = resolve(context.cwd, context.payload.localDesignPath)
  const saved = JSON.parse(readFileSync(join(root, 'design-context.json'), 'utf8'))
  if (!saved.styleRef) return prompt
  const resource = saved.styleResources
  if (!resource || resource.id !== saved.styleRef.id || typeof resource.path !== 'string'
    || !/^resources\/styles\/[a-z0-9-]+_[a-f0-9]{24}$/.test(resource.path)) throw new Error('invalid_image_style_resource')
  const style = readFileSync(join(root, resource.path, 'STYLE.md'), 'utf8')
  const name = style.match(/^# Selected Visual Style: (.+)$/m)?.[1]
  const direction = style.match(/^- Direction: ([\s\S]*?)\n\n## Usage contract/m)?.[1].trim()
  if (!name || direction === undefined) throw new Error('invalid_image_style_description')
  return `${prompt}\n\nSelected visual style: ${name}\n${direction}\nApply this visual treatment to the requested subject. Preserve the requested content and exact text; do not render the style name or these instructions as image text.`
}

function designSystemInstruction(localDesignPath: string, ref: DesignResourceRef, resource: PreparedDesignResource): string {
  return `- Design System reference: \`${ref.id}\` at \`${ref.version}\`. Read and apply the complete package in \`${localDesignPath}/${resource.path}/\`: \`DESIGN.md\` is the brand contract, \`tokens.css\` supplies concrete tokens, and \`components.html\` supplies component patterns.`
}

export function resourceRef(value: unknown, kind: DesignResourceRef['kind']): DesignResourceRef | null {
  if (value === null) return null
  if (!isRecord(value) || value.kind !== kind || typeof value.id !== 'string' || !value.id || typeof value.version !== 'string' || !value.version || typeof value.digest !== 'string' || !value.digest
    || (value.publisherId != null && typeof value.publisherId !== 'string'))
    throw RequestError.invalidParams({ reason: `invalid_${kind.replace('-', '_')}_ref` })
  return { kind, id: value.id, version: value.version, digest: value.digest, ...(value.publisherId ? { publisherId: value.publisherId } : {}) }
}

/** Validate client-owned routing metadata. Natural-language prompts never enter this function. */
export function designSelection(value: unknown): DesignTaskSelection | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value)) throw RequestError.invalidParams({ reason: 'invalid_design_type' })
  const hasDesignType = value.designType !== undefined
  if (hasDesignType && !DESIGN_TYPES.includes(value.designType as never)) throw RequestError.invalidParams({ reason: 'invalid_design_type' })
  if (hasDesignType ? value.designTypeSource !== 'user' : value.designTypeSource !== undefined) throw RequestError.invalidParams({ reason: 'design_type_must_be_user_selected' })
  if (!Object.hasOwn(value, 'templateRef') || !Object.hasOwn(value, 'designSystemRef') || !Object.hasOwn(value, 'mediaModelId')) throw RequestError.invalidParams({ reason: 'design_refs_must_be_explicit' })
  if (value.mediaModelId !== null && (typeof value.mediaModelId !== 'string' || !value.mediaModelId.trim())) throw RequestError.invalidParams({ reason: 'invalid_media_model' })
  // A missing type is the general design workspace; selected MVP routes share the same local canvas.
  if (hasDesignType && value.designType !== 'prototype' && value.designType !== 'image' && value.designType !== 'slide_deck' && value.designType !== 'video') throw RequestError.invalidParams({ reason: 'design_type_not_available' })
  return {
    ...(hasDesignType ? { designType: value.designType as DesignTaskSelection['designType'], designTypeSource: 'user' as const } : {}),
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
  let revision = 0
  let styleDecision = payload.styleDecision, styleRef = payload.styleRef, designSystemRef = payload.designSystemRef
  if (payload.localDesignPath) {
    try {
      const saved = JSON.parse(readFileSync(join(context.cwd, payload.localDesignPath, 'design-context.json'), 'utf8')) as Record<string, unknown>
      if (Number.isSafeInteger(saved.revision) && Number(saved.revision) >= 0) revision = Number(saved.revision)
      if (saved.styleDecision === 'selected' || saved.styleDecision === 'skipped') styleDecision = saved.styleDecision
      if (Object.hasOwn(saved, 'styleRef')) styleRef = isRecord(saved.styleRef) ? saved.styleRef as unknown as DesignResourceRef : null
      if (Object.hasOwn(saved, 'designSystemRef')) designSystemRef = isRecord(saved.designSystemRef) ? saved.designSystemRef as unknown as DesignResourceRef : null
    } catch { /* 文件缺失时只用负载 */ }
  }
  return {
    revision,
    ...(payload.designType ? { designType: payload.designType, designTypeSource: 'user' as const } : {}),
    ...(payload.initialArtifactType ? { initialArtifactType: payload.initialArtifactType } : {}),
    templateRef: payload.templateRef ?? null,
    designSystemRef: designSystemRef ?? null,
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

export function selectedResourceError(ref: DesignResourceRef, error: unknown): RequestError {
  const label = ref.kind === 'template' ? '模板' : ref.kind === 'style' ? '设计风格' : '设计系统'
  return RequestError.invalidParams({ reason: `所选${label}「${ref.id}」准备失败，请重试或重新选择：${errorDetail(error)}`, resourceKind: ref.kind, resourceId: ref.id })
}

export async function initializeDesignTask(cwd: string, sessionId: string, selection: DesignTaskSelection, canvasStore = new CanvasStore(), template?: PreparedDesignTemplate, resources?: TaskResources, source: DesignSourceKind = 'respub', imagesOnly = false): Promise<DesignTaskState> {
  const canvasId = randomUUID()
  const localDesignPath = `.monkeyai/design/${canvasId}`
  const target = resolve(cwd, '.monkeyai', 'design', canvasId)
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
  const prepare = async (ref: DesignResourceRef | null | undefined, materialize: typeof materializeVisualStyle) => {
    if (!ref) return null
    try {
      return await prepareSelectedResource(target, ref, resources, source, materialize)
    } catch (error) {
      throw selectedResourceError(ref, error)
    }
  }
  const styleResources = await prepare(state.styleRef, materializeVisualStyle)
  const designSystemResources = await prepare(state.designSystemRef, materializeDesignSystem)
  canvasStore.create(cwd, { id: canvasId, title: 'Untitled design' })
  atomicWrite(join(target, 'design-context.json'), JSON.stringify({
    schemaVersion: 1,
    designSessionId: state.designSessionId,
    workspacePath: resolve(cwd),
    canvasId: state.canvasId,
    ...(state.designType ? { designType: state.designType, designTypeSource: state.designTypeSource } : {}),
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
    canvasToolAllowlist: imagesOnly ? IMAGE_CANVAS : DESIGN_CANVAS_TOOLS,
  }, null, 2) + '\n')
  const workflow = imagesOnly ? `- This device creates flat images, including posters and logos. Use the session image model to generate or edit the image. Put its returned source_path on the canvas with canvas_create_image and use the workspace file for visual review. For a selected container, reuse its node ID. Ask before changing a request that requires editable layers or another artifact format.
- Respect the selected template, style and design system references below.` : `- ${state.designType ? `The user explicitly selected design capability \`${state.designType}\` for the first turn${state.initialArtifactType ? ` and initial artifact \`${state.initialArtifactType}\`` : ''}.` : 'The user selected the general design workspace without choosing a specific design type. Infer the requested artifact from the prompt and keep all work on the editable canvas.'} ${state.initialArtifactType === 'image' ? 'The initial artifact is `image`: load `canvas-workflow`, choose `poster` for posters, `greeting-card` for greeting cards, and fallback `image` only when no built-in specialty matches; reuse `design-review`. If delivery mode is unspecified, ask once with AskUserQuestion: 这次生成可编辑图，还是整图生成？ Reuse an existing answer; never infer no editing from silence. Confirm an unknown or ambiguous subject before creation. When the user explicitly needs no editable layers, generate the flat image directly and still run the full review, without external skill search or adaptation; this is not a request to skip review. Only an explicit request to skip the design workflow or jury review uses the quick `image-generation` skill. Preserve a complete target image prompt unchanged when generating flat output.' : ''} ${state.initialArtifactType === 'video' ? 'The initial artifact is `video`, so call `media_generate_video` with the mode matching the user request and supplied reference images, then pass its `source_path`, `duration_ms`, dimensions, and `generation_parameters` to `canvas_create_video`. Do not fall back to an HTML animation or claim completion before the asynchronous video task succeeds and the video node is on the canvas.' : ''} On later turns, switch only when the user explicitly asks for a poster, logo, or another artifact. If it is \`logo\`, use the logo workflow: follow a user-specified style or requested reference image directly; otherwise use design_catalog_logo_batch to draw four unused templates at random from the Logo secondary category (20 free entries), passing every previously shown template ID as exclude_ids on reroll; do not use semantic search. If the category API fails, yields fewer than four full prompts, or has fewer than four unused entries, fall back automatically to six distinct brand-led directions; wait for selection or reroll. Never deliver a single generic image as a final vector logo. Treat first-turn text describing icons, illustration, or signage as logo concept input rather than changing the selected route. A provided reference image adds analysis within the logo workflow; without it, skip that step. If logo-critical brand details are missing, ask instead of generating an unrelated image.
- For an initial \`logo\` task, before any media generation or vectorization, load the \`canvas-workflow\` skill with Skill, select its \`logo\` route with Workflow, and advance that route. Do not bypass it merely because the user pasted a complete image prompt or chose a homepage template. Within the logo route, if the user's complete prompt already specifies the desired target Logo and has no old brand to replace, and the entire current user message consists only of that prompt, call media_generate_user_prompt so the media service supplies the exact user message; do not write prompt yourself, paraphrase, translate, simplify, or add geometric/negative instructions. If the message includes instructions around a quoted prompt, do not send the entire message as the image prompt; clarify the prompt boundary or use the old-brand style-reference route when applicable. Only when the text describes an old-brand style reference should you preserve it as a quoted reference and add separate target-brand instructions; never invent a new subtitle or reuse old-industry metaphors as anatomy. First inspect the generated bitmap; only vectorize when its visual design is suitable.
- For a static image request, including an initial \`poster\`, banner or cover, load \`canvas-workflow\` and select \`poster\` for posters, \`greeting-card\` for greeting cards, or fallback \`image\` for Banner/brand images/covers without a built-in specialty. Each creation step automatically provides its own specialist Skill plus the shared \`image-production\` protocol; do not merge or preload other specialties. Resolve unknown subjects before creation. Ask once if editable-or-flat delivery is unspecified and reuse the answer. Flat output generates and reviews directly without external skill discovery or an HTML wrapper. Layered output retains only the elements the user actually needs to edit. Load \`html-design\` only when the chosen production method needs editable text; retain an independent background and same-position transparent text layer with \`pass_through=true\`, reusing a selected real HTML container when appropriate. Capture the actual composite through \`canvas_capture_preview\` with \`include_node_ids\`. Combine optional preparation and production in the creation stage, not extra mandatory checkpoints. Preserve real previews, five review roles, at most three rounds, existing work and cancellation rights.
- After a user pause, answer only the current question; never restart production because a workflow remains incomplete. Use Workflow action=resume only for an explicit request to continue and quote it in evidence.
- On later turns, keep the current artifact when the user is only editing it. If the user clearly requests a new artifact type, dynamically switch the active route for that request; do not force the old route.
- Select methods from the actual artifact and editing requirements, not a blanket poster-plus-HTML recipe. First inspect available skill names and descriptions; generic image-design or the ability to generate images does not itself cover the required design specialty. Only in the fallback image route, for a new layered task without a clearly matching method, use SkillSearch with the real artifact type and needs. Load a matching available=true result with Skill, using its exact name. If no suitable method is found or a material gap remains, search the web for skill / SKILL.md sources and read their original bodies; stop expanding the search once a suitable method is found. Product research is not skill research. The creation and revision steps permit public non-workflow method skills without changing the active workflow, its step, permissions or review gates. Do not call them before those steps or repeat already automatically loaded step skills. HTML is conditional on editable text; reference methods are conditional on actual supplied references. Flat output needs no external skill search or adaptation. Read the original skill body and necessary references, then adopt the whole method or borrow useful parts using real tools and schemas. Missing skills, unreadable sources or incompatible tools do not block production or become task errors; continue with native capabilities and record actual sources, adopted methods and delivery-relevant limitations. Do not claim an unperformed lookup found nothing. Do not create or modify skill files, scan the filesystem to bypass availability, execute external scripts, install dependencies, upload private files or change global configuration. Ask only when a mandated skill or a substitution materially changes delivery, editability, style or cost. Reuse confirmed choices for local edits and recovery. Subject confirmation, permissions, cancellation and full preview/review remain mandatory.
- Resource location anchor: original workspace ${JSON.stringify(resolve(cwd))}; task directory ${JSON.stringify(target)}. These locations do not change when you enter a worktree. Re-read ${JSON.stringify(join(target, 'design-context.json'))} for current selections. Style and design-system paths in that manifest are relative to this task directory; template paths are relative to the original workspace. Never rebase these references onto the new working directory. Reuse the original resources as references; do not copy or regenerate the package just to switch worktrees.
- Template reference: ${state.templateRef ? `\`${state.templateRef.id}\` at \`${state.templateRef.version}\`` : 'none; this does not prevent the logo workflow from searching the catalog when the user has not specified a direction; do not require a manual template selection'}.
- For a web prototype, first gather the essential requirements (purpose, audience, core pages and interactions). Ask only questions whose answers would materially affect the result. If no style was selected in task creation, call \`design_await_style_choice\` and wait for it to return in the same turn before creating HTML or generating images. The Host rejects both the first HTML node and the first fill of a user-created empty HTML container until the user selects or skips. For every distinct requested page without an existing selected container, call \`canvas_create_html\` before you start implementing that page, then write and commit that page in its own returned artifact. If the current user message references a selected HTML canvas node and asks to place, generate, or edit the prototype in that container, call \`canvas_get_selection\`; when that selected container is empty, the call waits for the style decision before returning. Then write the page directly into that node's returned \`artifact_path\`, and commit the same node ID whether the HTML container is empty or already contains content; do not copy it, call \`canvas_create_html\`, or create an adjacent node. One canvas HTML node represents exactly one page: never implement multiple pages or client-side routes inside one artifact, and never postpone creating a page node until after its code is written. The Host lays prototype pages out horizontally. Implement all navigation between prototype pages in the delivered page code using normal anchors, forms, or JavaScript navigation. Link to the target page with a real relative artifact path computed from the current \`artifact_path\` to the target \`artifact_path/index.html\` (sibling artifacts are typically \`../TARGET_NODE_ID/index.html\`). Navigation must work as a standalone website in a normal browser; never depend on canvas selection, preview-only attributes, host click interception, or chat state. Honor any visual direction already present in the user request. A design system is optional and never blocks creation; when selected, read and apply its complete local package. Never suggest a template unless explicitly requested.
- Browser panel visibility is controlled exclusively by the user in the client. Agents have no visibility parameter or panel-control tool. Search and page reading cannot expand or collapse the panel, even when asked to open a website. When the user closes the browser, continue all remaining research in the background without reopening it or asking to reopen it. If the user wants to see the page, tell them they can manually open the browser panel.
- To read or interact with a built-in webpage the user already opened, first call \`mcp__monkey_browser__browser_tabs\`, select this conversation's \`connectionId=builtin-browser\` tab (\`active=true\` identifies the displayed page), and use its supported \`browser_snapshot\` and interaction tools. Load those tools with ToolSearch as needed. Do not reopen the URL or require an extension connection. A closed panel does not revoke an existing page; never change panel visibility or steal focus. Follow user authorization for submissions, purchases, sends or deletions; never enter passwords or verification codes.
- Storyboard creation stops at saved, reviewed storyboard text. Video creation from storyboards and segment-card production controls are removed; do not suggest Confirm Segment, Continue Production, Generate Next Segment, or Preview Film. For existing video records, preserve media, historical input/review data, supplier requests and edited projects. Read the saved record and query unknown original tasks by their original IDs, at most once per user continuation; never create a replacement paid submission or claim that reading a task authorizes generation. Use canvas_production(read).recovery.submitted_tasks and resume_task(node_id) only for the selected original current or archived task. Retired generation, revision, strategy and media-confirmation actions are unavailable. Do not manufacture acceptance or tail frames, automatically continue into other segments, or silently change existing inputs. For any new explicit image or video request, including one based on a selected production plan or storyboard, use normal independent media tools without invoking a production workflow or adding per-segment confirmation or acceptance stages.
- Media tools automatically use the current default media model from client settings. Do not pass a \`model\` argument; changing the default takes effect on the next tool call.
- The canvas document at \`${state.localDesignPath}/canvas.json\` is Host-owned. Never edit it directly.
- ${state.designType === 'slide_deck' || state.designType === undefined && state.initialArtifactType !== 'poster' ? 'For slide decks, before creating any slide or presentation file, call Skill with the exact name `ppt-designer` and wait for it to load successfully; do not use Bash, find, grep, Glob, ToolSearch, or any local filesystem scan to locate this skill. Never infer, search for, or construct `skill_root` yourself: use only the skill root supplied by the successful Skill result. Do not read or execute any ppt-designer file, including `pick_layout.mjs`, before Skill succeeds. If Skill fails, stop and report the blocker; never bypass its gates or silently simplify. Then follow the loaded skill to create a real .pptx file in the workspace as the deliverable. When the user asks to replace or insert selected pages in an uploaded existing PPTX that is the immutable source while preserving unrelated original pages, select the `edit-existing-deck` route, rebuild only planned pages on Canvas, and use the deterministic OOXML patcher; never fall back to rebuilding the full deck. When the user asks to continue or modify the current Canvas deck, including rebuilding a chapter, stay on `create-deck` even if an exported .pptx exists in the workspace, update only the affected Canvas artifacts, and re-export. Do not load `canvas-workflow` to author the deck. If a template bundle was downloaded, read it first and use its layouts, styles, assets, and any included .pptx as the starting point inside `ppt-designer`; a template does not replace that skill. The following sample and full-deck rules apply only to the `create-deck` route. Before asking the user to approve a sample slide, create a real HTML slide with canvas_create_html and a unique 1-based slide_index, write the returned artifact_path/index.html, import any independent visual assets with canvas_add_artifact_asset, then call canvas_commit_html and canvas_capture_preview for that node. An empty HTML node, a local file path, or a chat description is not an approved sample. After approval, create and commit each remaining HTML slide as soon as it is ready, so users see pages incrementally. The cover is slide_index 1 and slide_index is the sole page order. These committed HTML artifacts are the authoritative input for editable PPTX export; Media MCP may produce separate illustration assets but must not generate entire image-based slides or text.' : state.designType === 'image' || state.initialArtifactType === 'poster' ? 'Follow the selected static-image workflow branch above. Flat output is an image node without an unnecessary HTML wrapper. Layered output retains a separate image background and transparent editable text layer; use canvas_capture_preview for the actual composite. Do not infer mandatory layers from the initial poster label.' : 'Create HTML nodes with `canvas_create_html`, import workspace images with `canvas_add_artifact_asset`, write only to its returned `artifact_path`, then call `canvas_commit_html`. If the user is asking for a slide deck, each slide must be its own HTML node created with a consecutive 1-based `slide_index`; passing `slide_index` is what makes the canvas lay the pages out in a row and enables PPTX export from this general workspace. Never pack several slides into one artifact, and never leave the pages without indexes.'}
- A webpage prototype preview is the page itself, not a video player. Never set \`controls\`. Do not use the catalog preview.mp4 as the hero or background; use the media URLs specified by the template skill. Follow that skill's playback rules instead of adding a play button.
- ${state.designType === 'slide_deck' || state.designType === undefined ? 'When the user requests a presentation, use the full PPTX workflow regardless of the initial workspace type; do not treat it as a poster. Load the \`ppt-designer\` skill with Skill and follow it; do not load \`canvas-workflow\`. After selecting a route, treat the current Workflow step as the only progress source: complete exactly that step, call Workflow with \`complete_step\` immediately, and wait for the next step. Never batch \`STORY.md\`, \`DESIGN.md\`, \`visual-plan.json\`, or their checks before reporting each preceding step. The \`learn-template\` and \`edit-existing-deck\` routes do not require unrelated public-topic research or a style selection card; never call \`design_await_style_choice\` on either route. The \`edit-existing-deck\` route must inherit the source PPTX visual style. Never ask the user to choose a PPTX rendering backend, install LibreOffice or other software, use QuickLook, or select XML parsing; use the automatic OOXML fallback from the loaded skill. On the \`create-deck\` route, before writing \`research.md\`, an outline, or any slide, call the already loaded \`mcp__monkey_browser__browser_research\` with separate focused queries. The host follows the live browser panel state (background by default, foreground when the user opens it, background again when closed); agents cannot change it. It returns discovery candidates only. Select multiple relevant and trustworthy URLs, then call \`mcp__monkey_browser__browser_builtin_open\` for each source before using it as evidence. Reading a source never expands the browser panel. Do not automatically expand or collapse the browser when research finishes, media generation starts, or the canvas changes. Only when the built-in tools are unavailable, disabled, or fail may you fall back to an already callable \`WebSearch\` and \`WebFetch\`. Never use curl, wget, or shell requests. After requirements and research are complete, if no style decision is recorded, call \`design_await_style_choice\` and wait for it to return in the same turn. Do not ask for visual confirmation through prose or AskUserQuestion. Then continue the content-first PPTX workflow. Do not select the \`poster\` route, pass \`include_node_ids\` to \`canvas_capture_preview\`, or create a composite image.' : state.designType === 'prototype' ? 'This session is a web prototype task, not a poster. Load \`canvas-workflow\` and stay on its \`create\` route. If no style decision is recorded after essential requirements are clear, call \`design_await_style_choice\` and wait for it to return in the same turn. Do not select the \`poster\` route, pass \`include_node_ids\` to \`canvas_capture_preview\`, or create a composite image.' : 'For static image tasks, select \`poster\`, \`greeting-card\` or fallback \`image\` from the actual artifact; image-design is only the fallback method finder, preserving subject confirmation and full review. Layered image outputs may use \`include_node_ids\`; prototype and PPTX outputs must not. Preserve the current request and its editable or flat output needs. Decide from the request: when the user asks for a slide deck, load the \`ppt-designer\` skill and follow it exactly as a PPTX task, including its STORY.md, DESIGN.md, visual-plan.json gates, and give every slide a unique 1-based \`slide_index\`. If the skill fails or is unavailable, stop and report the blocker; never skip gates or deliver a simplified substitute. Do not silently produce unindexed pages that overlap on the canvas.'}
- Media output targets are optional existing nodes, not names for future containers. On an empty canvas, with only a local reference file, or when creating independent media, omit \`anchor_node_id\` or pass null to both the media tool and \`canvas_create_image/video\`. No placeholder container is needed before generation. Omit \`placement_node_id\` or pass null when there is no real source text node. Never use empty strings, titles, invented IDs, or file paths as node IDs. If a target/placement check fails, inspect the actual canvas and correct the arguments instead of repeating the same call; reuse an already generated source_path after an import failure, never regenerate just to retry placement. Do not remove a user-specified target to bypass a lock or an unresolved target.
- Add workspace images with \`canvas_create_image\`; do not copy files into the canvas asset store yourself. When the current user message references a selected image canvas node and asks to generate or place content in that container, pass that node ID as \`anchor_node_id\` to \`canvas_create_image\`. The Host fills an empty image container in place; for a non-empty image container it preserves the original and creates a same-size result container beside it for comparison. Do not delete the original or overlay the result on it.
- For edits to a selected image, call \`canvas_get_selection\` first and use that image as the source. If the node includes \`marked_source\`, that file is what the user sees: brush strokes, shapes, and text are already drawn on it. Use \`marked_source\` whenever the request depends on those drawings, and do not write the drawings back into \`source\`. Choose media tools from the user's intended visual result rather than matching only the literal operation they named. Check whether the result actually satisfies the request; when a direct operation is unlikely to produce sufficient quality, consider a suitable image-to-image edit or generation approach instead. Ensure the delivered image's real format and properties, including transparency when required, match its intended use, then pass the selected container via \`canvas_create_image.anchor_node_id\`; the Host fills an empty image container in place and preserves a non-empty image container beside the new result for comparison.
- Move, resize, update, reorder, or delete nodes only through Canvas tools. Never delete a canvas container unless the user explicitly asks for deletion; replacement and editing are not deletion requests: ${DESIGN_CANVAS_TOOLS.map(name => `\`${name}\``).join(', ')}.
- The Host owns previews, reviews, history, snapshots, checkpoints, and releases.
- After the task enters \`APPLICATION\`, stop editing design files and modify only the generated application workspace.
`
  atomicWrite(join(target, 'DESIGN_TASK.md'), `# MonkeyAI Design Task

${workflow}
${state.styleRef && styleResources ? visualStyleInstruction(target, state.styleRef, styleResources) : '- Visual style reference: none.'}
${state.designSystemRef && designSystemResources ? designSystemInstruction(target, state.designSystemRef, designSystemResources) : '- Design System reference: none.'}
${template && state.designType ? templateInstructions({ ...template, path: resolve(cwd, template.path) }, state.designType) : ''}`)
  return state
}
