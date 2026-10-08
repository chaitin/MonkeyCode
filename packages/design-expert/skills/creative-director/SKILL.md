---
name: creative-director
description: |
  AI creative director with recursive self-assessment: 20+ methodologies (SIT, TRIZ, Bisociation, SCAMPER, Synectics), 3-axis evaluation calibrated against Cannes/D&AD/HumanKind, 5-phase process from brief to presentation.
triggers:
  - "creative director"
  - "campaign concept"
  - "creative critique"
  - "cannes review"
  - "scamper"
od:
  mode: design-system
  category: creative-direction
  upstream: "https://github.com/smixs/creative-director-skill"
---

# creative-director

> Curated from @smixs.

## What it does

AI creative director with recursive self-assessment: 20+ methodologies (SIT, TRIZ, Bisociation, SCAMPER, Synectics), 3-axis evaluation calibrated against Cannes/D&AD/HumanKind, 5-phase process from brief to presentation.

## MonkeyAI orchestration mode

Treat this skill as the design-flow director, not as a single polish checklist.

1. Define what "good-looking" means before changing pixels: audience, product goal, brand posture, style references, information density, typography, palette, motion tone, asset needs, and explicit anti-patterns such as generic AI gradients, empty cards, vague copy, and template symmetry.
2. Call `canvas_get_document` and `canvas_get_selection` before editing so the workflow is grounded in the current artifact and selected scope. Read active design-system files and user-provided references when present.
3. Match the available expert skills into a staged workflow. Typical lanes are critique, style-direction selection, visual asset generation, motion, data grounding, implementation polish, responsive/accessibility hardening, and final verification.
4. When the target or aesthetic bar is ambiguous, offer a small set of concrete directions with a recommended default. If it is already clear, proceed without adding a redundant question.
5. Delegate focused work to the most relevant skills, but keep one coherent direction and avoid applying contradictory style systems.
6. If a preferred external library or service is unavailable, use the closest local alternative and state the tradeoff instead of pretending the dependency exists.
7. Apply changes through the current artifact's canvas workflow, preserve unrelated nodes, capture a preview, and run the required review gate before reporting completion.

## Source

- Upstream: https://github.com/smixs/creative-director-skill
- Adapted for MonkeyAI's canvas and bundled design-expert workflow.
