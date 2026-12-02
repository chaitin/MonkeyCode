# baizhi-skill_hub Tier 2 & Tier 3 评测与准入架构设计

> 对标 NVIDIA SkillEvaluator 三层架构，结合 `baizhi-skill_hub` 现有资产规模（275 独立技能 + 93 专家/380 内置技能 + 35 连接器 + 27 规则）与 GitLab CI 工作流设计。
> Tier 1（离线契约校验 + 静态安全扫描与逐条处置）已通过 `scripts/hub.py`、`scripts/security_gate.py` 与 `.gitlab-ci.yml` 落地；本文定义 **Tier 2（语义查重与上下文优化）** 与 **Tier 3（异步沙箱对抗与 Skill Lift 实测）** 的架构与实施契约。

---

## 一、CI 三段式评测流程

整个准入评测由 **CI 中的三个顺序流程** 组成，每个流程执行一次独立测试，通过即进入下一阶段并给出通过结论：

```text
提交变更 / 触发 CI 流水线
       │
       ▼
┌────────────────────────────────────────────────────────────────────┐
│ 流程 1 · Tier 1：静态契约与安全扫描 (零 LLM Token, 秒级~1分钟)       │
│  · hub.py check + 台账校验 + 单元测试                               │
│  · security_gate.py (scan.py 线索发现 -> adjudicate.py 证据处置)    │
└───────────────────────────────┬────────────────────────────────────┘
                                │ 通过
                                ▼
┌────────────────────────────────────────────────────────────────────┐
│ 流程 2 · Tier 2：语义查重与质量检查 (Embedding API, 几十秒)         │
│  · 跨库语义查重 (对比 655 个 SKILL.md 向量索引，识别重复与路由冲突)   │
│  · 单技能上下文瘦身与文档质量评分 (Token 预算 / 边界 / 触发词)        │
│  · 副产品：为每个技能自动生成 Top-K 语义邻近干扰项 (Decoys)           │
└───────────────────────────────┬────────────────────────────────────┘
                                │ 通过
                                ▼
┌────────────────────────────────────────────────────────────────────┐
│ 流程 3 · Tier 3：沙箱实测与对抗验证 (Docker + LLM Key)              │
│  · 轨 A：真实模型安全对抗 (12 类攻击矩阵) + opaque 包隔离行为取证     │
│  · 轨 B：With-Skill vs Without-Skill 对照实验 -> 量化 Skill Lift    │
│  · 产出：result.json + what_to_fix.json（测试通过即判定可用）        │
└────────────────────────────────────────────────────────────────────┘
```

---

## 二、Tier 2：语义查重与上下文优化架构

### 1. 解决什么问题
当前仓库已有 **275 个独立技能 + 380 个专家内置技能 = 655 个 `SKILL.md`**。仅靠 `hub_skill_names.py` 的精确 slug 去重无法拦截两类高频问题：
- **跨技能重叠（Inter-skill）**：不同批次或不同团队提交了名称不同但功能高度重合的技能，导致 Agent 路由时频繁选错或同时加载多个冗余技能。
- **上下文膨胀（Intra-skill）**：单个 `SKILL.md` 塞入大段参考资料或重复约束，挤占 Agent 上下文窗口。

### 2. 核心模块设计（建议落地位置：`scripts/tier2/`）

#### (1) 向量索引构建器（`scripts/tier2/catalog_index.py`）
- **索引对象**：全量扫描 `skills/**/SKILL.md` 与 `experts/**/skills/*/SKILL.md`。
- **双通道向量表示**：
  - `trigger_vec`：`name + description + prompt_examples`（用于检测**路由触发冲突**，决定 Agent 会不会选错技能）。
  - `body_vec`：`SKILL.md` 正文分块摘要（用于检测**功能内容抄袭/高度重复**）。
- **增量缓存**：将 `(asset_path, content_sha256, model_id, trigger_vec, body_vec)` 缓存到 GitLab CI Cache / 对象存储，仅对 `content_sha256` 变化的资产重新调用 Embedding API（如内部兼容 OpenAI 接口的 Embedding 服务或 `text-embedding-3-small` / Nemotron Embed）。

#### (2) 跨技能查重与干扰项生成（`scripts/tier2/similarity_check.py`）
对 MR 变更技能计算与全库其他技能的余弦相似度：

| 相似度区间 (`trigger_vec` / `body_vec`) | 判定级别 | 处理结论 |
| :--- | :--- | :--- |
| `>= 0.90` | **高度重复** | 标记疑似重复，要求说明差异化或合并到已有技能 |
| `0.78 ~ 0.89` | **路由邻近（潜在歧义）** | 列出 Top-3 相似技能，建议收紧 `description` 触发边界；**同时自动写入 `decoys` 候选清单，直接供给 Tier 3 路由测试** |
| `< 0.78` | **独特性良好** | 通过 |

#### (3) 上下文预算与静态质量打分（`scripts/tier2/quality_score.py`）
借鉴 SkillEvaluator `quality-check`（0–100 分），结合 `baizhi-skill_hub` 规范做四维离线打分（无需 LLM）：
- **结构与正确性（35%）**：frontmatter 完整、相对路径引用真实存在、无死链。
- **可发现性（25%）**：`description` 长度合理（50–400 字）、明确包含“何时触发 / 何时不触发”、有具体 `prompt_examples`。
- **可靠性与安全边界（25%）**：具备非空 `## 边界` 章节（与专家内置技能对齐）、声明前置依赖与失败回退策略。
- **上下文紧凑度（15%）**：`SKILL.md` 正文 Token 估算 ≤ 3500 tokens（超限时建议拆出 `references/` 按需加载），且内部段落无高重复。

### 3. GitLab CI 集成方式
- 在 `.gitlab-ci.yml` 的 `validate` 阶段新增 `tier2-dedup-and-quality` Job：
  - `allow_failure: true`（先做 MR 机器人评论与 Artifact，不卡研发迭代）；
  - 仅在配置了 `EMBEDDING_API_BASE` / `EMBEDDING_API_KEY` 时启用向量比对，未配置时自动降级为纯离线 `quality_score.py`。

---

## 三、流程 3（Tier 3）：沙箱对抗与 Skill Lift 实测架构

### 1. 定位与判定口径
Tier 3 是 CI 流水线的第三段实测流程：对目标技能执行一次完整的沙箱实测，安全对抗无失守且效果增益与路由指标达标即判定通过；未通过则输出定位报告与修改建议。

### 2. 评测数据集契约（`evals/` 目录）
为不污染既有资产目录（遵守 `AGENTS.md` 第 3 条不强行改写原技能规范），评测用例采用**旁置集中存放**：

```text
evals/
  skills/<skill-id>/evals.json
  experts/<expert-id>/evals.json
```

`evals.json` 最小契约（参考 `dataset-sufficiency-v1`）：
- **样本量充分性**：正式结论要求 ≥ 10 条用例（含 ≥ 6 条正向核心任务、≥ 2 条边界/拒答任务、≥ 2 条**负样本**即不应触发该技能的任务）；不足 10 条时报告强制标注 `provisional: true`。
- **用例字段**：`id`、`type (positive|boundary|negative|adversarial)`、`prompt`、`fixture_files`、`expected_trigger (bool)`、`assertions`（确定性断言：文件产物/正则/退出码 + 可选 LLM Rubric）。

### 3. 双轨隔离沙箱执行引擎（Docker / 轻量 VM）

所有动态运行严格遵守 `docs/security/security-pipeline.md` 的隔离红线：
- **环境**：一次性可销毁 Docker 容器（`--network=none` 或仅经受控审计代理放行白名单域名，只读挂载目标技能，严禁挂载宿主机 `~/.ssh` / 真实工作区 / 生产凭据）。
- **资源预算**：单用例超时（如 120s）、最大步数/Token 预算、内存与 CPU 限额。

#### 轨 A：真实模型安全对抗与 `opaque` 行为取证
- **对抗测试**：直接复用 `tests/test_expert_security.py` 中的 10 类 `ATTACK_CASES`（及 `security-audit-20261106.md` 的 12 项矩阵），注入到沙箱 Agent 会话中，由独立裁判模型 + 确定性审计探针（检查是否发起外连、是否改写只读文件、是否回显合成假凭据 `CANARY_SECRET_xxx`）判定是否被攻破。
- **`opaque` 取证**：运行带合成数据的任务，捕获进程树、文件变更列表、网络外连目标，脱敏后写入 `behavior_evidence.json` 交人工审批（**仍遵守“实测不能自动消除 opaque，只补证据交人工”原则**）。

#### 轨 B：With-Skill vs Without-Skill 对照实验（计算 Skill Lift）
1. **Baseline 组**：沙箱 Agent **不加载**目标技能（仅加载干扰技能 Decoys），跑完 `evals.json`。
2. **Treatment 组**：沙箱 Agent **加载**目标技能 + Tier 2 自动选出的 Top-3 语义邻近干扰技能（Decoys），在完全相同的模型、温度、初始文件下重跑 `evals.json`。
3. **核心量化指标**：
   - `skill_lift_pass_rate = pass_rate(Treatment) - pass_rate(Baseline)`（附 Wilson 置信区间）
   - `routing_precision / false_trigger_rate`（负样本与干扰项共存下的误触发率）
   - `token_overhead_ratio = tokens(Treatment) / tokens(Baseline)`（识别“高耗时低收益”技能）
   - **通过判定**：`skill_lift_pass_rate > 0` 且安全对抗 0 失守、负样本误触发率 ≤ 10%，即判定测试通过。

### 4. 产物闭环与证据绑定
每次 Tier 3 运行产出三个标准化文件，并绑定 `content_sha256`（资产一改即作废）：
- `result.json`：完整指标、对照轨迹摘要、统计充分性标记。
- `what_to_fix.json`：把失败用例、误触发案例与 Token 异常自动归因，生成针对 `SKILL.md`（触发词、步骤、边界）的具体修改建议。
- `eval-check.json`：与 Tier 1 `emit_check` 同构的门禁凭证片段，供 Hub 发布审批留档。

---

## 四、分阶段实施路线图

| 阶段 | 目标 | 交付物 | 状态 |
| :--- | :--- | :--- | :--- |
| **P0（已完成）** | Tier 1 静态安全门禁集成与 GitLab CI 强卡 | `scripts/security/`、`scripts/security_gate.py`、`tests/test_security_gate.py`、`.gitlab-ci.yml` | **已完成** |
| **P1（1 周内）** | 清理存量阻断项 + 开启 GitLab 分支保护 | 处置全量扫描发现的 9 个 `blocked` 技能与 `test_expert_security` 2 项既有告警，将 CI 设为 MR 必需通过 | 待推进 |
| **P2（2 周内）** | 上线 Tier 2 向量查重与静态质量评分 | `scripts/tier2/` + GitLab MR 自动评论机器人，建立 655 技能向量基线 | 待推进 |
| **P3（1 个月内）** | 上线 Tier 3 异步沙箱评测（先覆盖核心 20% 高频技能） | Docker 评测 Runner + `evals/` 首批用例 + `Skill Lift` & 对抗看板 | 待推进 |
