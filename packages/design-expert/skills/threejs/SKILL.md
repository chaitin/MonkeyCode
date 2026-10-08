---
name: threejs
description: |
  Three.js skills for creating 3D elements and interactive experiences in the browser — scenes, materials, controls, and post-processing.
triggers:
  - "threejs"
  - "three.js"
  - "3d web"
  - "webgl scene"
  - "3d interactive"
od:
  mode: prototype
  category: 3d-shaders
  upstream: "https://github.com/CloudAI-X/threejs-skills"
---

# Three.js for web prototypes

Use this skill when a focused 3D or WebGL scene materially improves the current webpage. Do not add 3D as decoration when CSS, SVG, or an image communicates the idea more clearly.

## Workflow

1. Inspect the current artifact and selected scope with `canvas_get_document` and `canvas_get_selection`.
2. Define the scene's job in one sentence: product inspection, spatial navigation, data explanation, ambient identity, or another concrete purpose.
3. Reuse the project's existing Three.js setup when present. For a standalone HTML artifact, prefer an import map or a project-local dependency; do not invent unavailable packages.
4. Build the smallest scene that proves the idea: one renderer, one camera, deliberate lighting, bounded geometry/material count, and only the controls needed by the task.
5. Size the renderer from its container, cap device pixel ratio, update camera aspect on resize, and pause the render loop when the scene is offscreen or static.
6. Keep an accessible HTML layer for headings, instructions, controls, and fallback content. Canvas output must not be the only way to access important information.
7. Respect `prefers-reduced-motion`; disable automatic camera motion and provide a static fallback when motion is reduced.
8. Dispose geometries, materials, textures, controls, observers, and animation frames when replacing or unmounting the scene.
9. Commit the artifact, capture a preview, and verify loading, resizing, pointer/keyboard behavior, fallback behavior, and console errors.

## Guardrails

- Avoid huge uncompressed textures, excessive draw calls, invisible full-page canvases, and endless animation loops.
- Do not block reading or primary controls with pointer capture.
- Preserve a useful non-WebGL fallback for unsupported devices or failed asset loading.
- Use physically plausible lighting only when it serves the concept; a clear unlit or matcap treatment is often better for diagrams.
- Never claim a scene was verified unless the preview rendered successfully.

## Source

- Curated from CloudAI-X's Three.js skill catalogue and adapted into a self-contained MonkeyAI canvas workflow.
