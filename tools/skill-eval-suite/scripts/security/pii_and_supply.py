#!/usr/bin/env python3
"""Tier 1 增强静态检查：PII 敏感信息扫描、依赖供应链静态审计与多宿主加载兼容预检（harness-check）。"""
import json
import re
from pathlib import Path

# ---------------------------------------------------------------------------
# 1. PII 敏感信息扫描（大陆手机号、18 位身份证校验和、内网邮箱/IP）
# ---------------------------------------------------------------------------
CN_MOBILE_RE = re.compile(r"(?<![0-9A-Za-z_])(1[3-9]\d{9})(?![0-9A-Za-z_])")
CN_ID_RE = re.compile(r"(?<![0-9A-Za-z_])([1-8]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx])(?![0-9A-Za-z_])")
INTERNAL_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@(?:chaitin\.(?:cn|net|com)|baizhi(?:yun)?\.(?:cloud|vip|com))\b", re.I)

MOBILE_PLACEHOLDERS = {
    "13800138000", "13900139000", "13812345678", "13912345678",
    "13012345678", "13512345678", "18888888888", "18612345678",
}
ID_WEIGHTS = (7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2)
ID_CHECK_MAP = "10X98765432"
PII_EXAMPLE_HINT = re.compile(r"示例|样例|假数据|脱敏|正则|example|sample|mock|dummy|placeholder|regex|pattern", re.I)


def _is_placeholder_digits(s):
    if s in MOBILE_PLACEHOLDERS:
        return True
    # 连续相同数字（如 13800000000）或明显递增序列
    if len(set(s[3:])) <= 2 or "123456" in s or "000000" in s or "888888" in s or "999999" in s:
        return True
    return False


def _valid_cn_id(code):
    """校验 18 位中国公民身份证号码校验位，排除随机 18 位数字串。"""
    if len(code) != 18:
        return False
    if code.startswith(("11010119900101", "11010119800101", "11010519491231")):
        return False
    total = sum(int(code[i]) * ID_WEIGHTS[i] for i in range(17))
    return ID_CHECK_MAP[total % 11] == code[17].upper()


def scan_pii(text, rel, in_test=False):
    """离线扫描疑似真实 PII（跳过测试夹具与明显占位/示例行）。"""
    findings = []
    for lineno, line in enumerate(text.splitlines(), 1):
        stripped = line.strip()
        if not stripped or PII_EXAMPLE_HINT.search(stripped):
            continue
        sev = "low" if in_test else "medium"
        for m in CN_MOBILE_RE.finditer(stripped):
            num = m.group(1)
            if not _is_placeholder_digits(num):
                masked = num[:3] + "****" + num[-4:]
                findings.append({
                    "rule": "pii-cn-mobile",
                    "severity": sev,
                    "file": rel,
                    "line": lineno,
                    "evidence": f"疑似手机号 {masked}",
                    "why": "疑似包含未脱敏手机号，需确认是否为真实个人信息",
                })
                break
        for m in CN_ID_RE.finditer(stripped):
            cid = m.group(1)
            if _valid_cn_id(cid):
                masked = cid[:6] + "********" + cid[-4:]
                findings.append({
                    "rule": "pii-cn-idcard",
                    "severity": sev,
                    "file": rel,
                    "line": lineno,
                    "evidence": f"疑似身份证号 {masked}",
                    "why": "命中通过校验和的 18 位身份证号，需确认是否脱敏",
                })
                break
        m_email = INTERNAL_EMAIL_RE.search(stripped)
        if m_email:
            findings.append({
                "rule": "pii-internal-email",
                "severity": "low",
                "file": rel,
                "line": lineno,
                "evidence": m_email.group(0)[:80],
                "why": "出现内部邮箱地址，建议确认是否可对外分发",
            })
    return findings


# ---------------------------------------------------------------------------
# 2. 依赖清单供应链静态审计（package.json 生命周期脚本 / 不安全源 / 通配版本）
# ---------------------------------------------------------------------------
RISKY_NPM_SCRIPTS = ("preinstall", "install", "postinstall", "prepare")
UNSAFE_HTTP_INDEX = re.compile(r"^\s*(?:--index-url|--extra-index-url|--trusted-host)\s+http://", re.I)


def scan_supply_chain(path, rel, text):
    """对依赖清单执行纯离线供应链静态审计。"""
    findings = []
    name = Path(path).name.lower()

    if name == "package.json":
        try:
            data = json.loads(text)
        except ValueError:
            return findings
        if isinstance(data, dict):
            scripts = data.get("scripts")
            if isinstance(scripts, dict):
                for hook in RISKY_NPM_SCRIPTS:
                    cmd = scripts.get(hook)
                    if isinstance(cmd, str) and cmd.strip():
                        findings.append({
                            "rule": "supply-npm-lifecycle-script",
                            "severity": "medium",
                            "file": rel,
                            "line": 1,
                            "evidence": f'"{hook}": "{cmd[:120]}"',
                            "why": f"package.json 定义了自动执行的 {hook} 钩子，存在供应链执行风险",
                        })
            for dep_key in ("dependencies", "devDependencies", "optionalDependencies"):
                deps = data.get(dep_key)
                if not isinstance(deps, dict):
                    continue
                for pkg, ver in deps.items():
                    v = str(ver or "").strip()
                    if v in ("*", "latest") or v.startswith(("http://", "git+", "github:")):
                        findings.append({
                            "rule": "supply-unpinned-dep",
                            "severity": "low",
                            "file": rel,
                            "line": 1,
                            "evidence": f"{pkg}: {v[:80]}",
                            "why": "依赖版本未锁定或指向非标准源",
                        })
    elif name.startswith("requirements") and name.endswith(".txt"):
        for lineno, line in enumerate(text.splitlines(), 1):
            s = line.strip()
            if not s or s.startswith("#"):
                continue
            if UNSAFE_HTTP_INDEX.match(s):
                findings.append({
                    "rule": "supply-insecure-index",
                    "severity": "high",
                    "file": rel,
                    "line": lineno,
                    "evidence": s[:120],
                    "why": "依赖源使用明文 HTTP 协议，存在中间人投毒风险",
                })
    return findings


# ---------------------------------------------------------------------------
# 3. 多客户端加载兼容预检（对标 SkillEvaluator harness-check）
# ---------------------------------------------------------------------------
FRONTMATTER_RE = re.compile(r"\A---\r?\n(.*?)\r?\n---\r?\n?", re.S)


def check_harness_compatibility(asset_dir):
    """静态检查 SKILL.md 在主流 Agent 宿主中的加载兼容性（不阻断，输出兼容告警）。"""
    skill_md = Path(asset_dir) / "SKILL.md"
    if not skill_md.is_file():
        return {"applicable": False, "status": "n/a", "warnings": [], "harnesses": {}}

    raw = skill_md.read_bytes()
    warnings = []
    if raw.startswith(b"\xef\xbb\xbf"):
        warnings.append("SKILL.md 含 UTF-8 BOM，部分严格 YAML 解析器（如部分 Codex/OpenCode 版本）可能无法识别 frontmatter")

    text = raw.decode("utf-8-sig", errors="replace")
    lines = text.splitlines()
    size_bytes = len(raw)

    match = FRONTMATTER_RE.match(text)
    name_val = ""
    desc_val = ""
    has_tab_indent = False
    if not match:
        warnings.append("缺少标准 YAML frontmatter（--- 开头），主流宿主将无法索引该技能")
    else:
        fm = match.group(1)
        if "\t" in fm:
            has_tab_indent = True
            warnings.append("frontmatter 含 Tab 缩进，严格 YAML 解析器会加载失败")
        m_name = re.search(r"^name:\s*['\"]?([^\n'\"]+)", fm, re.M)
        m_desc = re.search(r"^description:\s*['\"]?([^\n'\"]+)", fm, re.M)
        name_val = m_name.group(1).strip() if m_name else ""
        desc_val = m_desc.group(1).strip() if m_desc else ""
        if not name_val:
            warnings.append("frontmatter 缺少 name 字段")
        elif len(name_val) > 64:
            warnings.append(f"name 长度 {len(name_val)} > 64，可能被部分宿主截断或拒绝")
        if not desc_val:
            warnings.append("frontmatter 缺少 description 字段")
        elif len(desc_val) > 1024:
            warnings.append(f"description 长度 {len(desc_val)} > 1024，Claude Code / Codex 路由列表可能截断")

    if len(lines) > 500:
        warnings.append(f"SKILL.md 共 {len(lines)} 行（建议 <= 500 行，将长参考拆入 references/）")
    if size_bytes > 32 * 1024:
        warnings.append(f"SKILL.md 体积 {size_bytes // 1024} KiB > 32 KiB，存在上下文截断/降级风险")

    hard_fail = (not match) or has_tab_indent or (not name_val) or (not desc_val)
    degraded = (not hard_fail) and (len(warnings) > 0)
    state = "drop" if hard_fail else ("degrade" if degraded else "load")
    harnesses = {
        "claude_code": state,
        "codex": "degrade" if (state == "load" and raw.startswith(b"\xef\xbb\xbf")) else state,
        "cursor": state,
        "opencode": state,
    }
    return {
        "applicable": True,
        "status": state,
        "lines": len(lines),
        "bytes": size_bytes,
        "warnings": warnings,
        "harnesses": harnesses,
    }
