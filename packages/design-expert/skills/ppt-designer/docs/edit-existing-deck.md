# 局部修改已有 PPTX

## 交付契约

已有 PPTX 是只读基线。模型只在 Canvas 重建需要替换或插入的页面；不得为了导出完整文件而重建无关页面。最终由 `scripts/patch_pptx.py` 把生成页面定点合并到源文件的新副本中。禁止覆盖源 PPTX。

合并器只允许改变 `[Content_Types].xml`、`ppt/presentation.xml`、其关系文件、被替换页面及新增部件。其他原始 ZIP entry 必须逐字节不变，否则合并失败。插页只改变演示顺序，不重命名后续原页面。

## EDIT_PLAN.json

工作区必须先创建 `EDIT_PLAN.json`：

```json
{
  "mode": "strict",
  "operations": [
    {
      "type": "replace",
      "source_slide_index": 7,
      "generated_slide_index": 1,
      "reason": "按用户要求重做第 7 页"
    },
    {
      "type": "insert_after",
      "source_slide_index": 10,
      "generated_slide_index": 2,
      "reason": "在原第 10 页后插入案例页"
    }
  ],
  "dependent_slides": []
}
```

- `source_slide_index` 永远指源 PPTX 的原始页码，不随本轮插页改变。
- `generated_slide_index` 从 1 连续编号，对应本轮 Canvas patch deck 的 `slide_index`。
- 同一生成页只能用于一个操作；同一源页面只能替换一次。
- `strict` 不更新目录、硬编码页码和引用；若用户要求连带更新，把这些页面明确加入 operations，并在 `dependent_slides` 记录原因。

## Canvas 和合并

1. 读取源页面预览、`DESIGN.md` 和本页材料，只按 operations 顺序创建受影响页面；调用 `canvas_create_html` 时传 `style_source=inherited`，第一个生成页使用 `slide_index=1`，而不是源页码。
2. 每页提交、截图和评审；确认布局、字体层级、色板、留白、重复装饰及源内容边界。
3. 调用 `canvas_prepare_pptx` 导出只包含受影响页面的 `generated-patches.pptx`。
4. 执行：

```bash
python {skill_root}/scripts/patch_pptx.py \
  --source "<源PPTX>" \
  --generated "<workspace>/generated-patches.pptx" \
  --plan "<workspace>/EDIT_PLAN.json" \
  --output "<workspace>/presentation-edited.pptx"
```

5. 必须读取同目录的 `presentation-edited.patch-report.json`，确认页数、operations、`preserved_slide_parts` 和 `verified_unchanged_original_parts`；没有报告或命令失败不得交付。

## 范围说明

- 替换页保留原 Presentation Slide ID 和页序；原备注、评论及标签关系会尽量保留。
- 插入页获得新的 Slide ID，并按计划插入原页面之后。
- 无关原部件内容保持不变；整个 `.pptx` ZIP 的二进制哈希会因重新打包而变化。
- 宏签名、数字签名、IRM、未知厂商扩展和损坏的关系图不在首版保证范围；遇到这些输入时停止并报告，不得静默移除。
