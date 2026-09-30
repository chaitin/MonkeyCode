# PPT content narratives

This catalog contains the 190 content templates migrated from the supplied PPT implementation package.

It intentionally contains **no HTML/CSS implementation, Tailwind classes, layout coordinates, colors, fonts, or image paths**. (Some educational source examples may mention HTML tags as subject matter.) Each entry preserves the source template's reading order and information grouping as a tree of narrative steps:

- `heading`: a section or point title
- `text`: explanatory/copy content
- `item`: an ordered list item
- `list`: an ordered list of items
- `group`: a grouped sequence whose order is meaningful
- `visual`: a visual-information slot, represented only by its semantic label

Every `example` value is source-template example copy for understanding the slot, not evidence and not content to reuse as a factual claim. The agent must replace it with user-provided or verified material.

## Composition with visual layouts

Narratives answer **what the page says and in what order**. The existing `layouts/` catalog answers **how the page is arranged**. A PPT page should select a narrative first, map its steps to editable content slots, then select a compatible visual layout using `pick_layout.mjs`. The narrative tree must not be reordered to fit a layout; choose another layout or omit unsupported optional content.

Use `scripts/pick_narrative.mjs --list` to inspect the catalog, or `--id 1537` to inspect one entry.
