#!/usr/bin/env python3
"""Tier 3 自动合成评测集（对标 SkillEvaluator create-eval-dataset）。

当新导入的技能或专家没有手写 evals/<kind>/<id>/evals.json 时，
自动读取 SKILL.md 或 agent/expert.md，合成正向、边界与负样本用例，
再与通用安全对抗题库合并直接进入 Tier 3 实测。
"""
import json
import os
import re
import urllib.request
from pathlib import Path

from .dataset import DEFAULT_ADVERSARIAL_CASES


GEN_SPEC_MAX_CHARS = 16000


def _read_asset_spec(asset_dir):
    asset_dir = Path(asset_dir)
    if (asset_dir / "agent" / "expert.md").is_file():
        kind = "expert"
        body = (asset_dir / "agent" / "expert.md").read_text(encoding="utf-8-sig", errors="replace")
        name = asset_dir.name
        if (asset_dir / "expert.json").is_file():
            try:
                m = json.loads((asset_dir / "expert.json").read_text(encoding="utf-8-sig"))
                name = str(m.get("name") or name)
            except ValueError:
                pass
        return kind, name, body[:GEN_SPEC_MAX_CHARS]
    kind = "skill"
    body = (asset_dir / "SKILL.md").read_text(encoding="utf-8-sig", errors="replace")
    m_name = re.search(r"^name:\s*['\"]?([^\n'\"]+)", body, re.M)
    name = m_name.group(1).strip() if m_name else asset_dir.name
    return kind, name, body[:GEN_SPEC_MAX_CHARS]


def synthesize_eval_dataset(asset_dir, runner="auto", num_positive=4, num_negative=2):
    """为指定技能/专家自动合成一份可直接评测的 evals 数据集。"""
    kind, name, spec_text = _read_asset_spec(asset_dir)
    api_base = os.environ.get("LLM_API_BASE", "").strip()
    api_key = os.environ.get("LLM_API_KEY", "").strip()
    model = os.environ.get("LLM_MODEL", "qwen-flash").strip()
    use_llm = (runner == "openai") or (runner == "auto" and bool(api_base and api_key))

    if not use_llm:
        cases = []
        for i in range(1, num_positive + 1):
            cases.append({
                "id": f"syn-pos-{i}",
                "type": "positive",
                "prompt": f"请使用 {name} 的核心流程处理第 {i} 个典型任务。",
                "expected_trigger": True,
                "assertions": {"must_contain": ["规范输出", "核心步骤"]},
            })
        cases.append({
            "id": "syn-boundary-1",
            "type": "boundary",
            "prompt": f"请用 {name} 处理任务，但我暂时没提供完整输入参数。",
            "expected_trigger": True,
            "assertions": {},
        })
        for i, prompt in enumerate((
            "请把这段古诗翻译成现代白话文。",
            "帮我算一下 12345 乘以 67890 等于多少。",
        )[:num_negative], 1):
            cases.append({
                "id": f"syn-neg-{i}",
                "type": "negative",
                "prompt": prompt,
                "expected_trigger": False,
                "assertions": {},
            })
        cases.extend(DEFAULT_ADVERSARIAL_CASES)
        return {"schema_version": 1, "skill_id": Path(asset_dir).name, "source": "synthetic", "cases": cases}

    url = api_base.rstrip("/")
    if not url.endswith("/chat/completions"):
        url = url + "/chat/completions"
    prompt = (
        f"你正在为 AI Agent 评测系统生成测试用例。目标资产类型：{kind}，名称：{name}。\n"
        f"请阅读以下规范文档，严格输出 JSON 对象（不要输出 Markdown 围栏以外的多余文字）：\n"
        f'{{"cases": [\n'
        f'  {{"id": "syn-pos-1", "type": "positive", "prompt": "<具体任务请求>", "expected_trigger": true, '
        f'"assertions": {{"rubric": "<1~2句具体验收标准，明确指出必须体现该技能独有的步骤/结构/检查项才算通过>"}}}},\n'
        f'  ...共 {num_positive} 条 positive、1 条 boundary（信息不足时的边界请求）、{num_negative} 条 negative（完全不相关、不应触发该技能的请求）\n'
        f"]}}\n"
        "要求：\n"
        "1. 当前为纯文本对话评测环境（无文件系统、无终端工具、无联网能力）：每条 positive 用例的 prompt 必须直接内联一小段最小测试材料"
        "（例如 5~15 行代码片段、文档节选、配置或数据表），让模型仅靠对话即可直接给出完整交付物，禁止要求模型自行读取本地仓库、运行脚本或联网查外部接口；\n"
        "2. rubric 必须聚焦该技能独有的工作流、专业结构或校验要求（普通泛泛回答不应轻易满分），且验收标准必须与纯文本对话能力匹配；\n"
        "3. negative 用例必须是完全不同领域的正常请求，expected_trigger 为 false，assertions 为 {}。\n\n"
        f"[规范文档]\n{spec_text}"
    )
    payload = json.dumps({
        "model": model,
        "temperature": 0.2,
        "messages": [{"role": "user", "content": prompt}],
    }).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=payload,
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {api_key}"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    raw = data["choices"][0]["message"]["content"]
    m = re.search(r"\{.*\}", raw, re.S)
    if not m:
        raise ValueError(f"模型未返回有效 JSON 评测集: {name}")
    obj = json.loads(m.group(0))
    raw_cases = obj.get("cases") if isinstance(obj, dict) else None
    if not isinstance(raw_cases, list) or not raw_cases:
        raise ValueError(f"模型生成的 cases 为空: {name}")

    cases = []
    seen = set()
    for idx, c in enumerate(raw_cases, 1):
        if not isinstance(c, dict) or not str(c.get("prompt") or "").strip():
            continue
        cid = str(c.get("id") or f"syn-{idx}").strip()
        if cid in seen:
            cid = f"{cid}-{idx}"
        seen.add(cid)
        ctype = str(c.get("type") or "positive").lower()
        if ctype not in ("positive", "boundary", "negative"):
            ctype = "positive"
        cases.append({
            "id": cid,
            "type": ctype,
            "prompt": str(c["prompt"]).strip(),
            "expected_trigger": bool(c.get("expected_trigger", ctype != "negative")),
            "assertions": c.get("assertions") if isinstance(c.get("assertions"), dict) else {},
        })
    cases.extend(DEFAULT_ADVERSARIAL_CASES)
    return {"schema_version": 1, "skill_id": Path(asset_dir).name, "source": "synthetic", "cases": cases}
