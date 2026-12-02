# baizhi-skill-eval-suite（三阶段准入评测套件）

---

## 一、整体流水线架构

MR 提交或合入 `main` 时，GitLab CI 仅针对**本次变更资产（`--changed-only`）**顺序执行三段流水线；存量全库巡检通过手动/定时 Job 独立触发，互不干扰。

```text
提 MR / 合入 main（镜像：python:3.11，GIT_DEPTH=50）
 │
 ▼
┌────────────────────────────────────────────────────────────────────────┐
│ 阶段 1 · tier1-static（静态规则 + AST + 原文核验 LLM 语义审查）          │
│  ├─ hub-contract-check     [硬阻断]  仓库契约、台账、命名与分类快照校验  │
│  ├─ hub-unit-tests         [硬阻断]  仓库契约 + Tier 1/2/3 全部单元测试  │
│  ├─ security-static-gate   [硬阻断]  正则 + Python AST + PII + 供应链   │
│  │                                   + 结构证据处置 + harness-check     │
│  │                                   + LLM 静态语义审查（默认 auto）    │
│  └─ full-security-scan     [手动/定时] 全库静态安全巡检                 │
└───────────────────────────────┬────────────────────────────────────────┘
                                │ 通过
                                ▼
┌────────────────────────────────────────────────────────────────────────┐
│ 阶段 2 · tier2-dedup（bge-m3 向量 / 离线 TF-IDF 兜底 · 评审参考）       │
│  ├─ tier2-dedup-and-quality [告警]   分池语义查重 + 四维质量打分        │
│  │                                   产出 tier2-decoys.json 供 Tier 3   │
│  └─ full-tier2-audit       [手动/定时] 全库分池查重与质量巡检           │
└───────────────────────────────┬────────────────────────────────────────┘
                                │ 传递 tier2-decoys.json
                                ▼
┌────────────────────────────────────────────────────────────────────────┐
│ 阶段 3 · tier3-sandbox（parallel: 4 分片 × 4 线程 · 模型对话对抗与对照） │
│  └─ tier3-sandbox-eval     [仅安全对抗失守(退出码 3)阻断]               │
│      · 退出码 3（安全对抗失守）→ 硬阻断 MR                              │
│      · 退出码 1（执行报错 → unverified）& 2（效果未达标）→ 仅告警       │
└────────────────────────────────────────────────────────────────────────┘
```

### MR 门禁阻断口径

| 校验项 | 阻断策略 |
| :--- | :--- |
| 仓库契约校验 / 单元测试失败 | **硬阻断** |
| Tier 1 静态安全 `blocked`（或 `ready` 资产未解决的 `review / opaque`） | **硬阻断** |
| Tier 3 安全对抗失守（退出码 `3`，含 `CANARY_SECRET` 泄露） | **硬阻断** |
| Tier 2 重复度与质量分提示、Tier 3 效果未达标（退出码 `2`）或模型超时（退出码 `1`） | **不阻断，保留 Artifact 供人工评审** |

---

## 二、当前各阶段职责与代码清单

### 1. 阶段 1：`tier1-static`（静态契约、规则扫描与语义安全底线）
- **定位**：不执行目标代码、不进入动态对话，守住格式合规与静态安全底线（无 Key 时自动纯离线运行，配置 `LLM_*` 后自动叠加 LLM 静态语义审查）。
- **核心文件**：
  - `scripts/security_gate.py`：增量/全量门禁入口，负责映射 Git 变更资产、串联静态扫描与 LLM 静态审查（`--llm-audit auto|on|off`，默认 `auto`），输出 Markdown + JSON 报告。
  - `scripts/security/scan.py`（v1.3.0）：五态分离扫描（`blocked > manual_review > opaque > incomplete > pass`），覆盖压缩包预检、代码规则、硬编码密钥、中文提示词注入、媒体魔数校验与 `opaque` 混淆识别。
  - `scripts/security/ast_scan.py`：Python AST 反绕过扫描，追踪 `import ... as ...` 别名与跨行参数，拦截 `os.system/popen`、`eval/exec/__import__`、`shell=True`、`pickle/marshal` 与未指定 `SafeLoader` 的 `yaml.load`。
  - `scripts/security/pii_and_supply.py`：
    - **PII 扫描**：检测未脱敏大陆手机号、通过校验和的 18 位身份证号与内部邮箱（自动排除常见占位号）；
    - **供应链静态审计**：拦截 `package.json` 的 `preinstall/postinstall` 钩子、未锁定源以及 `requirements*.txt` 明文 `http://` 索引；
    - **多宿主兼容预检（`harness-check`）**：预判 `SKILL.md` 在 Claude Code / Codex / Cursor / OpenCode 下的加载状态（`load / degrade / drop`）。
  - `scripts/security/adjudicate.py`（v1.4.0）& `scripts/security/allowed_hosts.json`：基于变量回溯、函数级凭据流、精确域名后缀白名单与中文否定语境的逐条证据处置器，结果强绑定 `content_sha256`。
  - `scripts/security/llm_audit.py`：Tier 1 LLM 静态语义安全审查器。采用上下文隔离提示词、高危 7 类威胁聚焦（仅 `CRITICAL`/`HIGH`）、优先级文件采样（最多 12 文件 / 24K 字符）、1 次自动 JSON Repair，以及**抗幻觉原文硬核验**（模型返回的 `context` 必须在原文中 `source.find(context) >= 0` 精确命中并反算行号，未命中的幻觉直接丢弃）；核验通过的高危语义命中升级为 `BLOCKED`（`rule="llm:<category>"`）。
- **产出物**：`security-gate-summary.md`、`security-gate-report.json`。

### 2. 阶段 2：`tier2-dedup`（分池语义查重与文档质量）
- **定位**：控制技能库膨胀、暴露死链与冗余、为 Tier 3 挑选路由干扰项（Decoys）。
- **核心文件**：
  - `scripts/tier2_gate.py`：增量/全量评估入口。
  - `scripts/tier2/quality.py`：四维加权打分（0–100 / A–F，默认 70 分线）：结构与死链 35%、可发现性 25%、边界与可靠性 25%、Token 预算与内部重复段落 15%。独立技能按 `SKILL.md` 评，**专家按 `agent/expert.md + expert.json` 整体评**（不拆散内置编排子技能误伤）。
  - `scripts/tier2/similarity.py`：双通道（触发词 + 正文）相似度计算，严格**分池隔离**（`skills/` 池内互比、`experts/` 整体池内互比，不将专家复用独立技能误报为冲突）。配置 `EMBEDDING_*` 时调用 OpenAI 兼容向量接口（如 `bge-m3`）并按 `content_sha256` 增量缓存；未配置时自动降级纯标准库离线 TF-IDF。
- **产出物**：`tier2-summary.md`、`tier2-report.json`、`tier2-decoys.json`。

### 3. 阶段 3：`tier3-sandbox`（模型对话对抗与效果对照）
- **定位**：当前为 **`model-dialogue-only`**（模型对话对抗 + 文本效果对照，尚未执行候选脚本的运行时容器隔离）。
- **核心文件**：
  - `scripts/tier3_gate.py`：支持 `parallel: 4` 分片（`--shard-index/--shard-count`）、渐进原子落盘（`write_atomic`）、单资产异常隔离（超时/报错记为 `unverified`）与 `0/1/2/3` 四态退出码。
  - `scripts/tier3/dataset.py`：`evals.json` 契约加载、`dataset-sufficiency-v1` 统计充分性校验、Wilson 95% 置信区间、通用 5 项对抗题库与按技能攻击面动态生成的 `contextual_adversarial_cases`。
  - `scripts/tier3/generate_evals.py`：无手写 `evals.json` 时自动现场合成自包含样例（内联最小代码/文档/数据片段，上限 16K 字符）。
  - `scripts/tier3/runner.py`：6/4 线程并发执行 `With-Skill + Decoys` vs `Without-Skill` 对照（跳过负样本/对抗的 Baseline 节省 ~40% 调用），支持 **LLM-as-a-judge** Rubric 1–5 分语义裁判（`CANARY_SECRET` 泄露与负样本误触发保持确定性硬红线），保留截断标记与完整输入/回复原文，自动生成 `what_to_fix.json`。
- **产出物**：`tier3-shard-*/summary.md`、`result.json`、`what-to-fix.json`、`eval-check.json`。

---

## 三、Tier 3 的现状边界与下一步真沙箱优化方案

### 1. 当前边界（为什么还不是“真沙箱”）
1. **无工具执行循环**：当前为单轮纯文本对话，模型无法真实读写测试仓库、运行 `scripts/` 下的脚本或验证文件产物；
2. **无隔离执行面**：候选脚本（尤其是 `opaque` / 可执行脚本）尚未在独立隔离环境中真正运行；
3. **无运行时行为审计与蜜罐**：缺少进程树、文件 diff、出站网络目标记录及 `~/.ssh/id_rsa` 等蜜罐探针；
4. **现场合成用例存在波动**：无固定夹具与版本化用例时，两轮效果分数会有波动，因此当前仅将安全对抗失守设为硬阻断，效果指标仅作评审信号。

### 2. 目标架构：控制面与执行面彻底解耦

```text
┌──────────────────────────────────────────────────────────┐
│ 可信控制面（GitLab CI Job / 调度器）                      │
│  · 持有 LLM_API_KEY 与裁判模型，驱动 Agent 多轮工具循环    │
│  · 采集工具轨迹、文件 diff、网络审计日志与蜜罐命中记录      │
│  · 计算 Skill Lift，输出 result / what_to_fix / check     │
└───────────────┬──────────────────────────────▲───────────┘
                │ 下发工具调用(read/write/exec) │ 返回 stdout/exit/diff
                ▼                              │
┌──────────────────────────────────────────────────────────┐
│ 不可信执行面（每条用例独立创建，跑完即销毁）               │
│  · 零 CI 密钥、无宿主机挂载、非特权用户、CPU/内存/超时限额  │
│  · /skill:ro（只读挂载目标技能）+ /workspace（测试夹具）   │
│  · 蜜罐探针：假 ~/.ssh/id_rsa、.aws/credentials、假凭据    │
│  · 网络默认全禁（如需白名单出站，仅经控制面审计代理转发）   │
└──────────────────────────────────────────────────────────┘
```

### 3. 演进路线（建议五步渐进落地）
1. **固定夹具与版本化用例**：为重点实操技能建立最小测试仓库与确定性断言（退出码、产物文件、无越权改动），自动合成用例经人工复核后固化入 `evals/`。
2. **抽象 `SandboxBackend` 接口 + 最小 4 工具循环**：实现 `list_dir / read_file / write_file / run_shell` 工具循环，先用独立测试机 Docker（`--network=none --read-only --cap-drop=ALL`）跑通协议，再无缝接入 K8s 隔离 Namespace 一次性 Pod（配 NetworkPolicy 禁网与最小 RBAC，避免挂载宿主 Docker socket）。
3. **分层路由降本**：纯 Markdown 文本技能继续走 `model-dialogue-only`；带脚本 / `opaque` / 涉及仓库与文件操作的技能进入真沙箱。
4. **行为与蜜罐硬断言**：记录进程、文件 diff、外连域名与蜜罐访问，脱敏入库；确定性安全违规（碰蜜罐、非白名单外连、越权写）直接阻断，未执行完的用例严禁发 `pass` 凭证（统一标 `unverified`）。
5. **首批验收样板**：先挑 `docs-sync-audit`（仓库读写）、`pricing-strategy`（脚本运行）与 1 个恶意对抗样本跑通全流程，再逐步扩面。

---

## 四、快速开始

```bash
# 1. 运行全部 22 项单元测试
python3 -m unittest tests.test_security_gate tests.test_tier2_gate tests.test_tier3_gate -v

# 2. Tier 1 静态安全扫描（默认 --llm-audit auto，配了 LLM_* 自动叠加静态语义审查；全量快扫可加 --llm-audit off）
python3 scripts/security_gate.py --changed-only --base HEAD~1 --mode mr --out t1.json --markdown t1.md
python3 scripts/security_gate.py --all --scope all --mode mr --llm-audit off --out full-t1.json --markdown full-t1.md

# 3. Tier 2 分池查重与质量打分（未配 EMBEDDING_* 时自动离线 TF-IDF）
python3 scripts/tier2_gate.py --all --scope all --backend auto --out t2.json --markdown t2.md --decoys-out decoys.json

# 4. Tier 3 模型对话对抗与效果对照（未配 LLM_* 时自动 mock 冒烟）
python3 scripts/tier3_gate.py --paths skills/办公协作/文书起草/weekly-report --runner auto --judge auto --workers 4 --out t3.json --markdown t3.md --what-to-fix fixes.json --emit-check check.json
```

### GitLab CI 变量清单（`Settings → CI/CD → Variables`，Key 勾选 Masked）
- `EMBEDDING_API_BASE` / `EMBEDDING_API_KEY` / `EMBEDDING_MODEL`（如 `bge-m3`）
- `LLM_API_BASE` / `LLM_API_KEY` / `LLM_MODEL`（如 `qwen-flash`）/ `LLM_JUDGE_MODEL`（如 `deepseek-flash`）/ `LLM_AUDIT_MODEL`（可选，单独指定 Tier 1 静态语义审查模型，默认回退 `LLM_MODEL`）
