# 图片风格模板契约 v1

模板是可复用数据，不是技能正文或可编辑图层。仅使用实际读取的参考图，不上传私有素材到第三方反推网站。

## 字段

- `schema_version`：固定为 1。
- `name`：简短风格名称。
- `source_images`：实际读取的图片路径数组，至少一项；不是凭空编造的地址。
- `style_profile`：对象，必须包含 `medium`、`rendering`、`lines`、`lighting`、`texture`、`shapes`、`detail_density`（非空字符串或未知时 null），以及 `palette`（描述颜色角色与配比的字符串数组）。这些字段只能存可跨主体迁移的视觉特征。
- `composition_profile`：可迁移的构图和留白原则数组；不含具体原图主体，仅在用户要求参考版式时使用。
- `text_style`：字形、层级、对齐和文字区原则数组；不含原图文案。
- `excluded_content`：不应自动带到新图的具体角色、产品、品牌、文字、地标或情节数组。
- `prompt_template`：中文自然语言模板，必须且只能包含一次 `{{subject}}`；可选占位符只有 `{{scene}}`、`{{text}}`、`{{brand}}`。不写模型名称、固定比例参数或原图专有内容。
- `negative_constraints`：有图像证据或用户明确要求的避免项数组；不要附加一套通用审美禁令。
- `evidence`：至少一项，每项含非空的 `trait`（风格特征）与 `observation`（在图片哪个区域看到了什么）。
- `uncertainties`：未知或难以验证的特征数组。
- `validation_status`：固定为 `analysis_only`；不得把格式校验成功写成生图效果验证成功。

## 使用与检查

独立提取保存为工作区 `image-styles/<name>.json`，不得覆盖同名文件。用本技能的 `scripts/check_template.mjs` 检查文件；返回 `style_template_ok` 只证明字段与占位符符合契约。

组合流程可传递同结构内存对象。已有模板直接复用，不依赖原图仍然存在，不重新提取，不把路径缺失当成必须补图；只有用户要求核对原图时才重新读取来源。

生成时由 image-style-generation 填入本次主体与可选内容。未提供的可选项移除，不把占位符、字段说明或 excluded_content 原样送入生成提示词。原图文字只能作为排除证据，不自动变成本次文案。输出比例和画质在生成时查询当前模型，不能由来源图片或模板猜测。

自检：换成“咖啡杯”和“自行车”两个不同主体，只检查文字模板是否仍然成立，不为自检付费生图。若句子仍指向原图人物或故事，先移除内容污染。无法确认的特征写入 uncertainties，不以精确技术参数掩饰未知。
