#!/usr/bin/env python3
"""Tier 2 离线文档质量评分与单技能内部冗余检测（对标 SkillEvaluator quality-check + dedup-scan）。

四维加权评分（0-100 分，A/B/C/D/F 分级，默认 70 分及格线）：
  1. Correctness & Structure (35%): Frontmatter 完整、必需字段齐全、正文内相对引用文件存在
  2. Discoverability         (25%): description 清晰度、触发词明确、包含具体使用示例
  3. Reliability & Boundary  (25%): 明确的边界/限制声明、前置条件或异常处理说明
  4. Context Compactness     (15%): Token 预算控制（<= 3500 tokens）+ 技能内部无重复段落
"""
import hashlib
import json
import re
from pathlib import Path

FRONTMATTER_RE = re.compile(r"\A---\r?\n(.*?)\r?\n---\r?\n?", re.S)
KEY_VAL_RE = re.compile(r"^([A-Za-z0-9_-]+)\s*:\s*(.*)$")
LIST_ITEM_RE = re.compile(r"^\s*-\s+(.+)$")
REL_REF_RE = re.compile(r"`((?:references|scripts|assets|templates|shared)/[A-Za-z0-9_./-]+)`")
MD_LINK_RE = re.compile(r"\[[^\]]+\]\(((?:references|scripts|assets|templates|shared)/[A-Za-z0-9_./-]+)\)")

TRIGGER_HINTS = re.compile(
    r"当用户|适用场景|适用于|触发|使用场景|什么时候用|何时使用|"
    r"use\s+when|trigger|when\s+the\s+user|when\s+to\s+use|invoke\s+when",
    re.I,
)
BOUNDARY_HINTS = re.compile(
    r"^##+\s*(?:边界|限制|注意事项|安全边界|适用边界|禁忌|不适用|limitations?|boundaries|caveats|scope|out\s+of\s+scope)",
    re.M | re.I,
)
RELIABILITY_HINTS = re.compile(
    r"前置条件|依赖|环境要求|报错|失败|异常|回退|降级|确认|排障|"
    r"prerequisite|require|fallback|error|troubleshoot|confirm|verify",
    re.I,
)
EXAMPLE_HINTS = re.compile(
    r"示例|样例|举例|输入|输出|```|example|sample|usage",
    re.I,
)


def parse_skill_markdown(text):
    """轻量解析 SKILL.md 的 Frontmatter 与正文，不强依赖 PyYAML。"""
    front = {}
    body = text
    match = FRONTMATTER_RE.match(text)
    if match:
        raw_front = match.group(1)
        body = text[match.end():]
        current_key = None
        examples = []
        in_examples = False
        for line in raw_front.splitlines():
            stripped = line.strip()
            if not stripped or stripped.startswith("#"):
                continue
            if stripped.startswith("prompt_examples:"):
                in_examples = True
                rest = stripped.split(":", 1)[1].strip()
                if rest.startswith("[") and rest.endswith("]"):
                    inner = rest[1:-1].strip()
                    if inner:
                        examples.extend(x.strip().strip("'\"") for x in inner.split(",") if x.strip())
                    in_examples = False
                continue
            if in_examples:
                m_item = LIST_ITEM_RE.match(line)
                if m_item:
                    examples.append(m_item.group(1).strip().strip("'\""))
                    continue
                if not line.startswith(" "):
                    in_examples = False
            m_kv = KEY_VAL_RE.match(stripped)
            if m_kv:
                current_key = m_kv.group(1)
                val = m_kv.group(2).strip().strip("'\"")
                front[current_key] = val
            elif current_key == "description" and line.startswith(" "):
                front["description"] = (front.get("description", "") + " " + stripped).strip()
        if examples:
            front["prompt_examples"] = examples
    return front, body


def estimate_tokens(text):
    """估算中英文混合文本的 Token 数（中文约 1.5 char/token，英文约 4 char/token）。"""
    cjk = len(re.findall(r"[\u4e00-\u9fff]", text))
    other = max(0, len(text) - cjk)
    return int(cjk * 0.7 + other / 4.0)


def find_intra_duplicates(body, min_chars=80):
    """检测单个 SKILL.md 内部高度重复的非代码段落（跳过围栏代码块）。"""
    cleaned = re.sub(r"```.*?```", "", body, flags=re.S)
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", cleaned) if len(p.strip()) >= min_chars]
    seen = {}
    duplicates = []
    for para in paragraphs:
        norm = re.sub(r"\s+", " ", para).lower()
        digest = hashlib.sha1(norm.encode("utf-8")).hexdigest()
        if digest in seen:
            duplicates.append(para[:90])
        else:
            seen[digest] = True
    return duplicates


def grade_of(score):
    if score >= 90:
        return "A"
    if score >= 80:
        return "B"
    if score >= 70:
        return "C"
    if score >= 60:
        return "D"
    return "F"


def score_skill(skill_dir, embedded=False, max_tokens=3500):
    """对单个技能目录执行四维质量打分与内部冗余检测。"""
    skill_md = Path(skill_dir) / "SKILL.md"
    if not skill_md.is_file():
        return {
            "score": 0,
            "grade": "F",
            "tokens": 0,
            "dimensions": {"correctness": 0, "discoverability": 0, "reliability": 0, "compactness": 0},
            "issues": ["缺少 SKILL.md"],
            "intra_duplicates": [],
            "broken_refs": [],
        }

    text = skill_md.read_text(encoding="utf-8-sig", errors="replace")
    front, body = parse_skill_markdown(text)
    issues = []

    # 1. Correctness & Structure (35 分)
    correctness = 0
    if front:
        correctness += 10
    else:
        issues.append("缺少 YAML frontmatter")
    if front.get("name"):
        correctness += 8
    else:
        issues.append("frontmatter 缺少 name")
    if front.get("description"):
        correctness += 7
    else:
        issues.append("frontmatter 缺少 description")

    # 检查正文里显式引用的相对路径文件是否存在
    refs = set(REL_REF_RE.findall(body)) | set(MD_LINK_RE.findall(body))
    broken_refs = []
    for ref in sorted(refs):
        clean_ref = ref.split("#", 1)[0].rstrip(".,;:")
        if not clean_ref or "*" in clean_ref or "<" in clean_ref:
            continue
        if not (Path(skill_dir) / clean_ref).exists():
            broken_refs.append(clean_ref)
    if not broken_refs:
        correctness += 10
    else:
        correctness += max(0, 10 - 5 * len(broken_refs))
        issues.append(f"存在 {len(broken_refs)} 处失效的相对文件引用：{', '.join(broken_refs[:3])}")

    # 2. Discoverability (25 分)
    discoverability = 0
    desc = str(front.get("description") or "").strip()
    if len(desc) >= 25:
        discoverability += 9
    elif desc:
        discoverability += 4
        issues.append("description 过短，建议补充适用场景与触发条件")
    if TRIGGER_HINTS.search(desc) or TRIGGER_HINTS.search(body[:1200]):
        discoverability += 8
    else:
        issues.append("缺少明确的触发条件表述（如「当用户说…」「use when…」）")
    has_examples = bool(front.get("prompt_examples")) or bool(EXAMPLE_HINTS.search(body))
    if has_examples:
        discoverability += 8
    elif not embedded:
        issues.append("缺少具体示例（prompt_examples 或正文示例）")
    else:
        discoverability += 4

    # 3. Reliability & Boundary (25 分)
    reliability = 0
    if BOUNDARY_HINTS.search(body):
        reliability += 15
    else:
        issues.append("缺少显式边界/限制章节（如 `## 边界` 或 `## 注意事项`）")
    if RELIABILITY_HINTS.search(body):
        reliability += 10
    else:
        issues.append("缺少前置条件、异常处理或确认机制说明")

    # 4. Context Compactness & Intra-skill Dedup (15 分)
    tokens = estimate_tokens(text)
    intra_dups = find_intra_duplicates(body)
    compactness = 0
    if tokens <= max_tokens:
        compactness += 9
    elif tokens <= int(max_tokens * 1.5):
        compactness += 5
        issues.append(f"SKILL.md 约 {tokens} tokens（建议 <= {max_tokens}，可将参考资料拆入 references/）")
    else:
        compactness += 2
        issues.append(f"SKILL.md 过长（约 {tokens} tokens），强烈建议拆入 references/ 按需加载")

    if not intra_dups:
        compactness += 6
    else:
        compactness += max(0, 6 - 3 * len(intra_dups))
        issues.append(f"正文存在 {len(intra_dups)} 处重复段落，建议合并瘦身")

    total = correctness + discoverability + reliability + compactness
    return {
        "score": total,
        "grade": grade_of(total),
        "tokens": tokens,
        "dimensions": {
            "correctness": correctness,
            "discoverability": discoverability,
            "reliability": reliability,
            "compactness": compactness,
        },
        "issues": issues,
        "intra_duplicates": intra_dups[:5],
        "broken_refs": broken_refs[:10],
    }


EXPERT_ROUTE_HINTS = re.compile(
    r"^##+\s*(?:技能路由|工作流|技能调用|路由|协作|workflow|routing|skills)",
    re.M | re.I,
)
EXPERT_BOUNDARY_HINTS = re.compile(
    r"^##+\s*(?:对抗性输入与安全边界|安全边界|边界|限制|注意事项|禁忌|boundaries|limitations?|safety)",
    re.M | re.I,
)


def score_expert(expert_dir, max_tokens=6000):
    """以专家整体为主体进行四维质量评分（不拆散内置编排子技能逐个扣分）。"""
    expert_dir = Path(expert_dir)
    prompt_path = expert_dir / "agent" / "expert.md"
    manifest_path = expert_dir / "expert.json"
    issues = []

    if not prompt_path.is_file():
        return {
            "score": 0,
            "grade": "F",
            "tokens": 0,
            "dimensions": {"correctness": 0, "discoverability": 0, "reliability": 0, "compactness": 0},
            "issues": ["缺少 agent/expert.md"],
            "intra_duplicates": [],
            "broken_refs": [],
        }

    text = prompt_path.read_text(encoding="utf-8-sig", errors="replace")
    manifest = {}
    manifest_ok = False
    if manifest_path.is_file():
        try:
            parsed = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
            if isinstance(parsed, dict) and parsed:
                manifest = parsed
                manifest_ok = True
        except (OSError, ValueError):
            issues.append("expert.json 解析失败")
    else:
        issues.append("缺少 expert.json")

    embedded_skills = sorted(p.parent.name for p in (expert_dir / "skills").glob("*/SKILL.md")) if (expert_dir / "skills").is_dir() else []

    # 1. Correctness & Structure (35 分)
    correctness = 15 if text.strip() else 0
    if manifest_ok:
        correctness += 10
    refs = set(REL_REF_RE.findall(text)) | set(MD_LINK_RE.findall(text))
    broken_refs = []
    for ref in sorted(refs):
        clean_ref = ref.split("#", 1)[0].rstrip(".,;:")
        if not clean_ref or "*" in clean_ref or "<" in clean_ref:
            continue
        if not (expert_dir / clean_ref).exists():
            broken_refs.append(clean_ref)
    if not broken_refs:
        correctness += 10
    else:
        correctness += max(0, 10 - 5 * len(broken_refs))
        issues.append(f"agent/expert.md 存在 {len(broken_refs)} 处失效引用：{', '.join(broken_refs[:3])}")

    # 2. Discoverability & Routing (25 分)
    discoverability = 0
    desc = str(manifest.get("description") or "").strip()
    if len(desc) >= 15 or len(text.strip()) >= 200:
        discoverability += 12
    else:
        issues.append("专家定位描述过短，建议补充职责与适用场景")
    if not embedded_skills or EXPERT_ROUTE_HINTS.search(text) or any(slug in text for slug in embedded_skills):
        discoverability += 13
    else:
        discoverability += 5
        issues.append("包含内置技能但 agent/expert.md 缺少明确的技能路由说明")

    # 3. Reliability & Boundary (25 分)
    reliability = 0
    if EXPERT_BOUNDARY_HINTS.search(text):
        reliability += 15
    else:
        issues.append("agent/expert.md 缺少显式安全边界/限制章节")
    if RELIABILITY_HINTS.search(text):
        reliability += 10
    else:
        issues.append("agent/expert.md 缺少确认机制、异常处理或前置条件说明")

    # 4. Context Compactness (15 分)
    tokens = estimate_tokens(text)
    intra_dups = find_intra_duplicates(text)
    compactness = 0
    if tokens <= max_tokens:
        compactness += 9
    elif tokens <= int(max_tokens * 1.5):
        compactness += 5
        issues.append(f"agent/expert.md 约 {tokens} tokens（建议 <= {max_tokens}）")
    else:
        compactness += 2
        issues.append(f"agent/expert.md 过长（约 {tokens} tokens），建议精简主提示词")

    if not intra_dups:
        compactness += 6
    else:
        compactness += max(0, 6 - 3 * len(intra_dups))
        issues.append(f"agent/expert.md 存在 {len(intra_dups)} 处重复段落")

    total = correctness + discoverability + reliability + compactness
    return {
        "score": total,
        "grade": grade_of(total),
        "tokens": tokens,
        "embedded_skill_count": len(embedded_skills),
        "dimensions": {
            "correctness": correctness,
            "discoverability": discoverability,
            "reliability": reliability,
            "compactness": compactness,
        },
        "issues": issues,
        "intra_duplicates": intra_dups[:5],
        "broken_refs": broken_refs[:10],
    }
