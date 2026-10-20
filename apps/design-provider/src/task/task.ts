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

export function persistDesignSystemSelection(cwd: string, design: DesignTaskState, designSystemRef: DesignResourceRef | null) {
  const dir = join(cwd, design.localDesignPath)
  const resource = designSystemRef ? materializeDesignSystem(dir, designSystemRef) : null
  const contextPath = join(dir, 'design-context.json')
  const context = JSON.parse(readFileSync(contextPath, 'utf8'))
  if (isRecord(context)) {
    context.designSystemRef = designSystemRef
    context.designSystemResources = resource
    writeFileSync(contextPath, JSON.stringify(context, null, 2) + '\n', { mode: 0o600 })
  }
  const taskPath = join(dir, 'DESIGN_TASK.md')
  const reference = designSystemRef && resource
    ? designSystemInstruction(design.localDesignPath, designSystemRef, resource)
    : '- Design System reference: none.'
  writeFileSync(taskPath, readFileSync(taskPath, 'utf8').replace(/^- Design System reference:.*$/m, reference), { mode: 0o600 })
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
  let styleDecision = payload.styleDecision, styleRef = payload.styleRef, designSystemRef = payload.designSystemRef
  if (payload.localDesignPath) {
    try {
      const saved = JSON.parse(readFileSync(join(context.cwd, payload.localDesignPath, 'design-context.json'), 'utf8')) as Record<string, unknown>
      if (saved.styleDecision === 'selected' || saved.styleDecision === 'skipped') styleDecision = saved.styleDecision
      if (Object.hasOwn(saved, 'styleRef')) styleRef = isRecord(saved.styleRef) ? saved.styleRef as unknown as DesignResourceRef : null
      if (Object.hasOwn(saved, 'designSystemRef')) designSystemRef = isRecord(saved.designSystemRef) ? saved.designSystemRef as unknown as DesignResourceRef : null
    } catch { /* 文件缺失时只用负载 */ }
  }
  return {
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
    canvasToolAllowlist: DESIGN_CANVAS_TOOLS,
  }, null, 2) + '\n', { mode: 0o600 })
  writeFileSync(join(target, 'DESIGN_TASK.md'), `# MonkeyAI Design Task

- ${state.designType ? `The user explicitly selected design capability \`${state.designType}\` for the first turn${state.initialArtifactType ? ` and initial artifact \`${state.initialArtifactType}\`` : ''}.` : 'The user selected the general design workspace without choosing a specific design type. Infer the requested artifact from the prompt and keep all work on the editable canvas.'} ${state.initialArtifactType === 'image' ? 'The initial artifact is `image`, so this is direct image generation, not a design workflow. Load the `image-generation` skill and deliver one editable image node by calling `media_generate_image`, then passing the returned `source_path` to `canvas_create_image`. Do not load `canvas-workflow`, and do not run poster layering, logo exploration, jury review, vectorization, or HTML wrapping. If the user message is already a complete image prompt, pass it through unchanged.' : ''} ${state.initialArtifactType === 'video' ? 'The initial artifact is `video`, so call `media_generate_video` with the mode matching the user request and supplied reference images, then pass its `source_path`, `duration_ms`, dimensions, and `generation_parameters` to `canvas_create_video`. Do not fall back to an HTML animation or claim completion before the asynchronous video task succeeds and the video node is on the canvas.' : ''} On later turns, switch only when the user explicitly asks for a poster, logo, or another artifact. If it is \`logo\`, use the logo workflow: follow a user-specified style or requested reference image directly; otherwise use design_catalog_logo_batch to draw four unused templates at random from the Logo secondary category (20 free entries), passing every previously shown template ID as exclude_ids on reroll; do not use semantic search. If the category API fails, yields fewer than four full prompts, or has fewer than four unused entries, fall back automatically to six distinct brand-led directions; wait for selection or reroll. Never deliver a single generic image as a final vector logo. Treat first-turn text describing icons, illustration, or signage as logo concept input rather than changing the selected route. A provided reference image adds analysis within the logo workflow; without it, skip that step. If logo-critical brand details are missing, ask instead of generating an unrelated image.
- For an initial \`logo\` task, before any media generation or vectorization, load the \`canvas-workflow\` skill with Skill, select its \`logo\` route with Workflow, and advance that route. Do not bypass it merely because the user pasted a complete image prompt or chose a homepage template. Within the logo route, if the user's complete prompt already specifies the desired target Logo and has no old brand to replace, and the entire current user message consists only of that prompt, call media_generate_user_prompt so the media service supplies the exact user message; do not write prompt yourself, paraphrase, translate, simplify, or add geometric/negative instructions. If the message includes instructions around a quoted prompt, do not send the entire message as the image prompt; clarify the prompt boundary or use the old-brand style-reference route when applicable. Only when the text describes an old-brand style reference should you preserve it as a quoted reference and add separate target-brand instructions; never invent a new subtitle or reuse old-industry metaphors as anatomy. First inspect the generated bitmap; only vectorize when its visual design is suitable.
- For an initial \`poster\` task, before calling any media or Canvas write tool, load the \`canvas-workflow\` skill with Skill, select its \`poster\` route with Workflow, and advance that route. This is mandatory even when the user supplied a complete prompt or selected a template. Do not use the generic \`create\` route. In \`resolve-subject\`, disambiguation means that only one plausible entity remains: if research finds two or more entities matching an unexplained abbreviation or name and the user's context does not uniquely select one, immediately use \`AskUserQuestion\` to list the candidates and wait. Multiple sources supporting one candidate, search rank, recency, or popularity do not permit choosing it for the user. Do not call media tools, create nodes, or write poster copy before the entity is uniquely identified. After browser research is complete and before any media generation or Canvas creation, preserve the user's browser visibility choice; agents cannot expand or collapse the client browser panel. The first editable poster must be an independent image background plus a same-position, same-size transparent HTML text overlay created with \`pass_through=true\`; never embed or copy the background into the HTML artifact. Before delivery, call \`canvas_capture_preview\` with the text node as \`node_id\` and the background image node in \`include_node_ids\` so Host creates the separate \`合成海报\` image node. Do not claim completion without all three nodes.
- On later turns, keep the current artifact when the user is only editing it. If the user clearly requests a new artifact type, dynamically switch the active route for that request; do not force the old route.
- If the requested artifact has no dedicated workflow, preserve its name and use the closest supported create workflow only after telling the user that it is a fallback.
- Template reference: ${state.templateRef ? `\`${state.templateRef.id}\` at \`${state.templateRef.version}\`` : 'none; this does not prevent the logo workflow from searching the catalog when the user has not specified a direction; do not require a manual template selection'}.
${state.styleRef && styleResources ? visualStyleInstruction(state.localDesignPath, state.styleRef, styleResources) : '- Visual style reference: none.'}
${state.designSystemRef && designSystemResources ? designSystemInstruction(state.localDesignPath, state.designSystemRef, designSystemResources) : '- Design System reference: none.'}
- For a web prototype, first gather the essential requirements (purpose, audience, core pages and interactions). Ask only questions whose answers would materially affect the result. If no style was selected in task creation, call \`design_await_style_choice\` and wait for it to return in the same turn before creating HTML or generating images. The Host rejects both the first HTML node and the first fill of a user-created empty HTML container until the user selects or skips. For every distinct requested page without an existing selected container, call \`canvas_create_html\` before you start implementing that page, then write and commit that page in its own returned artifact. If the current user message references a selected HTML canvas node and asks to place, generate, or edit the prototype in that container, call \`canvas_get_selection\`; when that selected container is empty, the call waits for the style decision before returning. Then write the page directly into that node's returned \`artifact_path\`, and commit the same node ID whether the HTML container is empty or already contains content; do not copy it, call \`canvas_create_html\`, or create an adjacent node. One canvas HTML node represents exactly one page: never implement multiple pages or client-side routes inside one artifact, and never postpone creating a page node until after its code is written. The Host lays prototype pages out horizontally. Implement all navigation between prototype pages in the delivered page code using normal anchors, forms, or JavaScript navigation. Link to the target page with a real relative artifact path computed from the current \`artifact_path\` to the target \`artifact_path/index.html\` (sibling artifacts are typically \`../TARGET_NODE_ID/index.html\`). Navigation must work as a standalone website in a normal browser; never depend on canvas selection, preview-only attributes, host click interception, or chat state. Honor any visual direction already present in the user request. A design system is optional and never blocks creation; when selected, read and apply its complete local package. Never suggest a template unless explicitly requested.
- Browser panel visibility is controlled exclusively by the user in the client. Agents have no visibility parameter or panel-control tool. Search and page reading cannot expand or collapse the panel, even when asked to open a website. When the user closes the browser, continue all remaining research in the background without reopening it or asking to reopen it. If the user wants to see the page, tell them they can manually open the browser panel.
- To read or interact with a built-in webpage the user already opened, first call \`mcp__monkeyai_browser__browser_tabs\`, select this conversation's \`connectionId=builtin-browser\` tab (\`active=true\` identifies the displayed page), and use its supported \`browser_snapshot\` and interaction tools. Load those tools with ToolSearch as needed. Do not reopen the URL or require an extension connection. A closed panel does not revoke an existing page; never change panel visibility or steal focus. Follow user authorization for submissions, purchases, sends or deletions; never enter passwords or verification codes.
- For storyboard-based video production, use canvas_production, never direct media generation even when legacy storyboards do not yet have a production record. Create the current segment group before asking how it starts: the previous accepted video's actual tail, a new first frame, or direct video without a first frame, subject to real model capabilities. Put any generated first frame on the canvas for user review. A start option explicitly displaying concrete tasks and parameters authorizes only those tasks. Image review can combine adoption with the explicitly displayed current video request; adoption alone pauses generation until the user clicks Continue Production and authorizes it. Use a separate generation question only when the concrete request was not already authorized; a whole-film request, ordinary image adoption, or another segment's authorization does not authorize this video. Immediately put each generated video in its segment group for playback, then stop the turn when read.recovery.segment_card is present. Only the group's Confirm Segment button accepts the actual result and captures its cut tail; do not ask video_review through AskUserQuestion. Acceptance does not start another segment. The user can select any segment to generate or redo independently; Generate Next Segment is only a convenience, not an authorization gate. Do not require previous acceptance, other segment completion, whole-film sealing or the whole-film workflow to generate a selected segment. Continuity and shared-reference risks are advisory; the user decides first and last frame sources or neither, subject to actual model support. Final Preview Film is a trusted UI assembly action, not an Agent compose call. The user decides acceptance, changes, or a reshoot. Self-checks provide evidence-based suggestions only; sampled frames are not full-video review. Never discard, change the staging, or regenerate unseen material on the user's behalf. Preserve previous versions; query unknown original tasks rather than creating another paid submission. Any segment can be revised before/during generation, after adoption, or after assembly: default to the target only, preserve other segments, and confirm its actual first/end-frame sources and supported settings; expand the scope only when explicitly requested through canvas_production(prepare_revision), then the unchanged native Host question. Revision approval creates a new version, not a paid authorization; keep adopted storyboard text, plot, dialogue, duration and order unchanged. Preserve old supplier requests and projects, resume archived versions only by their original node_id with resume_version, and save a separate new project after new material is individually authorized and accepted.
- Media tools automatically use the current default media model from client settings. Do not pass a \`model\` argument; changing the default takes effect on the next tool call.
- The canvas document at \`${state.localDesignPath}/canvas.json\` is Host-owned. Never edit it directly.
- ${state.designType === 'slide_deck' ? 'For slide decks, before creating any slide or presentation file, call Skill with the exact name `ppt-designer` and wait for it to load successfully; do not use Bash, find, grep, Glob, ToolSearch, or any local filesystem scan to locate this skill. Never infer, search for, or construct `skill_root` yourself: use only the skill root supplied by the successful Skill result. Do not read or execute any ppt-designer file, including `pick_layout.mjs`, before Skill succeeds. Then follow the loaded skill to create a real .pptx file in the workspace as the deliverable. When the user asks to replace or insert selected pages in an uploaded existing PPTX that is the immutable source while preserving unrelated original pages, select the `edit-existing-deck` route, rebuild only planned pages on Canvas, and use the deterministic OOXML patcher; never fall back to rebuilding the full deck. When the user asks to continue or modify the current Canvas deck, including rebuilding a chapter, stay on `create-deck` even if an exported .pptx exists in the workspace, update only the affected Canvas artifacts, and re-export. Do not load `canvas-workflow` to author the deck. If a template bundle was downloaded, read it first and use its layouts, styles, assets, and any included .pptx as the starting point inside `ppt-designer`; a template does not replace that skill. The following sample and full-deck rules apply only to the `create-deck` route. Before asking the user to approve a sample slide, create a real HTML slide with canvas_create_html and a unique 1-based slide_index, write the returned artifact_path/index.html, import any independent visual assets with canvas_add_artifact_asset, then call canvas_commit_html and canvas_capture_preview for that node. An empty HTML node, a local file path, or a chat description is not an approved sample. After approval, create and commit each remaining HTML slide as soon as it is ready, so users see pages incrementally. The cover is slide_index 1 and slide_index is the sole page order. These committed HTML artifacts are the authoritative input for editable PPTX export; Media MCP may produce separate illustration assets but must not generate entire image-based slides or text.' : state.initialArtifactType === 'poster' ? 'Follow the mandatory poster workflow above. Do not import the generated background into the HTML artifact; create it as an independent image node, then create only the transparent text overlay HTML and composite both nodes through canvas_capture_preview.' : 'Create HTML nodes with `canvas_create_html`, import workspace images with `canvas_add_artifact_asset`, write only to its returned `artifact_path`, then call `canvas_commit_html`.'}
- A webpage prototype preview is the page itself, not a video player. Never set \`controls\`. Do not use the catalog preview.mp4 as the hero or background; use the media URLs specified by the template skill. Follow that skill's playback rules instead of adding a play button.
- ${state.designType === 'slide_deck' ? 'This session is a PPTX task, not a poster. Load the \`ppt-designer\` skill with Skill and follow it; do not load \`canvas-workflow\`. After selecting a route, treat the current Workflow step as the only progress source: complete exactly that step, call Workflow with \`complete_step\` immediately, and wait for the next step. Never batch \`STORY.md\`, \`DESIGN.md\`, \`visual-plan.json\`, or their checks before reporting each preceding step. The \`learn-template\` and \`edit-existing-deck\` routes do not require unrelated public-topic research or a style selection card; never call \`design_await_style_choice\` on either route. The \`edit-existing-deck\` route must inherit the source PPTX visual style. Never ask the user to choose a PPTX rendering backend, install LibreOffice or other software, use QuickLook, or select XML parsing; use the automatic OOXML fallback from the loaded skill. On the \`create-deck\` route, before writing \`research.md\`, an outline, or any slide, call the already loaded \`mcp__monkeyai_browser__browser_research\` with separate focused queries. The host follows the live browser panel state (background by default, foreground when the user opens it, background again when closed); agents cannot change it. It returns discovery candidates only. Select multiple relevant and trustworthy URLs, then call \`mcp__monkeyai_browser__browser_builtin_open\` for each source before using it as evidence. Reading a source never expands the browser panel. Do not automatically expand or collapse the browser when research finishes, media generation starts, or the canvas changes. Only when the built-in tools are unavailable, disabled, or fail may you fall back to an already callable \`WebSearch\` and \`WebFetch\`. Never use curl, wget, or shell requests. After requirements and research are complete, if no style decision is recorded, call \`design_await_style_choice\` and wait for it to return in the same turn. Do not ask for visual confirmation through prose or AskUserQuestion. Then continue the content-first PPTX workflow. Do not select the \`poster\` route, pass \`include_node_ids\` to \`canvas_capture_preview\`, or create a composite image.' : state.designType === 'prototype' ? 'This session is a web prototype task, not a poster. Load \`canvas-workflow\` and stay on its \`create\` route. If no style decision is recorded after essential requirements are clear, call \`design_await_style_choice\` and wait for it to return in the same turn. Do not select the \`poster\` route, pass \`include_node_ids\` to \`canvas_capture_preview\`, or create a composite image.' : 'Poster layering and \`include_node_ids\` are only for an explicit poster task on the \`poster\` route.'}
- Add workspace images with \`canvas_create_image\`; do not copy files into the canvas asset store yourself. When the current user message references a selected image canvas node and asks to generate or place content in that container, pass that node ID as \`anchor_node_id\` to \`canvas_create_image\`. The Host fills an empty image container in place; for a non-empty image container it preserves the original and creates a same-size result container beside it for comparison. Do not delete the original or overlay the result on it.
- For edits to a selected image, call \`canvas_get_selection\` first and use that image as the source. Choose media tools from the user's intended visual result rather than matching only the literal operation they named. Check whether the result actually satisfies the request; when a direct operation is unlikely to produce sufficient quality, consider a suitable image-to-image edit or generation approach instead. Ensure the delivered image's real format and properties, including transparency when required, match its intended use, then pass the selected container via \`canvas_create_image.anchor_node_id\`; the Host fills an empty image container in place and preserves a non-empty image container beside the new result for comparison.
- Move, resize, update, reorder, or delete nodes only through Canvas tools. Never delete a canvas container unless the user explicitly asks for deletion; replacement and editing are not deletion requests: ${DESIGN_CANVAS_TOOLS.map(name => `\`${name}\``).join(', ')}.
- The Host owns previews, reviews, history, snapshots, checkpoints, and releases.
- After the task enters \`APPLICATION\`, stop editing design files and modify only the generated application workspace.
${template && state.designType ? templateInstructions(template, state.designType) : ''}`, { mode: 0o600 })
  return state
}
