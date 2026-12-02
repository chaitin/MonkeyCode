#!/usr/bin/env python3
"""离线静态安全扫描：只读解析技能包，不执行候选代码、不联网、不安装依赖。

用法：
  python3 scripts/scan.py --target 解包目录 --out scan.json
  python3 scripts/scan.py --archive 分发包.zip --out scan.json --emit-check security-check.json

--archive 会校验压缩包并解包到临时目录，再按内容哈希确认扫描对象就是该分发包；
不使用 --archive 时只扫描目录，结论只覆盖目录内容。
"""
import argparse
import hashlib
import json
import os
import re
import stat
import tempfile
import zipfile
from pathlib import Path, PurePosixPath

SCANNER = "skill-static-scan"
SCANNER_VERSION = "1.3.0"
RULES_VERSION = "2026-12-01"

try:
    from .ast_scan import scan_python_ast
    from .pii_and_supply import scan_pii, scan_supply_chain
except ImportError:
    from ast_scan import scan_python_ast
    from pii_and_supply import scan_pii, scan_supply_chain
MAX_FILE_BYTES = 2 * 1024 * 1024
MAX_FILES = 2000
MAX_DEPTH = 8
# .svg 是文本格式，加进来才能逐行分析；漏掉它会被记为"未知类型未分析"，
# 实测 contextweave 仅因一个 soft-grid.svg 整包落入 incomplete。
TEXT_SUFFIXES = {".md", ".mdx", ".txt", ".py", ".sh", ".bash", ".zsh", ".js", ".mjs",
                 ".patch", ".proto", ".template", ".tmpl", ".lock",
                 ".cjs", ".ts", ".json", ".yaml", ".yml", ".toml", ".ini",
                 ".cfg", ".conf", ".env", ".csv", ".rb", ".ps1", ".html",
                 ".svg", ".vue", ".jsx", ".tsx", ".markdown", ".rst"}
BINARY_SUFFIXES = {".so", ".dylib", ".exe", ".dll", ".bin", ".pyc", ".whl",
                   ".pkl", ".onnx", ".pt", ".safetensors", ".zip", ".tar", ".gz"}
# 媒体资源不是可执行内容，也不是「没读到」：它是包自带的素材。
# 实测 video-shotcraft 与 huashu-design 各带几个 mp3 背景乐，
# 旧逻辑把这些记为「超过单文件分析上限」，整包卡在 review，
# 而它们既不参与执行，也不可能藏代码（二进制头已可判）。
MEDIA_SUFFIXES = {".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac",
                  ".mp4", ".mov", ".avi", ".mkv", ".webm",
                  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico",
                  ".ttf", ".otf", ".woff", ".woff2"}
# 三态互斥：读得完（readable）／读不完（opaque）／没读到（incomplete）。
# 只有 opaque 才需要隔离实测；读得完的包沙箱没有增量，没读到的先补读。
# 二进制的判据是内容不是后缀：改个扩展名不该让它变成"文本"。
BINARY_MAGIC = (b"\x7fELF", b"MZ", b"\xca\xfe\xba\xbe", b"\xfe\xed\xfa\xce",
                b"\xfe\xed\xfa\xcf", b"\xcf\xfa\xed\xfe", b"PK\x03\x04",
                b"\x1f\x8b")
# 字符串字面量是数据，不是执行。规则按"去掉字面量后的代码"匹配，
# 否则测试夹具、文档示例里写的恶意样本会被当成真实行为——那是误报，会把正常包判成阻断。
STRING_LITERAL = re.compile(r'"(?:\\.|[^"\\\n])*"|\'(?:\\.|[^\'\\\n])*\'')
# Markdown 表格行多是字段说明，不是指令；命中降为线索，仍需人工看一眼。
TABLE_ROW = re.compile(r"^\|.*\|$")
# 判断"这是不是测试文件"只能看内容，不能看目录名。
# 旧做法按 tests/ fixtures/ 等目录名降级，实测等于开了一条通道：
# 把 os.system('rm -rf /') 放进 tests/evil.py，整包判 pass，放根目录才判 blocked。
# 而它本来要防的误报，在 5 个真包里一次都没发生过——那些 tests 目录零命中，
# 真实误报全在 hooks/ 与 references/，和目录名无关。
TEST_MARKER = re.compile(
    r"import unittest|from unittest|import pytest|from pytest|"
    r"\bdef test_\w+\s*\(|\bclass Test\w*\s*[(:]|"
    r"\bdescribe\s*\(|\bit\s*\(\s*['\"]|"
    r"\.assert\w*\s*\(|\bexpect\s*\(")
# 明显的占位符不是真凭据，示例几乎总是这几种形态。
# 判据必须落在「整串」，不能命中一段就放过；也不能一见字母表就判占位。
# 实测踩过两头：原写法用裸子串 abcdefgh 做排除，真密钥里恰好含这 8 个字母就
# 被当成占位符、高危照样放行；收紧成"含字母表即占位"后，示例里的
# AKIAABCDEFGHIJKLMNOP 又被当成真密钥阻断，带示例的正常包全过不去。
# 所以先剥掉厂商前缀，再要求剩余部分整体是重复块或连续序列。
VENDOR_PREFIX = re.compile(r"^(?:AKIA|ASIA|ghp_|gho_|xox[baprs]-|sk-|pk-)", re.IGNORECASE)
# sk-proj-xxx 这类带项目段的前缀：只剥已知项目名，不贪吃密钥主体。
PROJECT_SEGMENT = re.compile(r"^(?:proj|live|test|ant|svcacct)-", re.IGNORECASE)
ALNUM_RUN = "abcdefghijklmnopqrstuvwxyz0123456789"


def is_placeholder(token):
    """整串都是重复块或连续字母表序列，才算占位，不当成真凭据。"""
    body = PROJECT_SEGMENT.sub("", VENDOR_PREFIX.sub("", token))
    if not body:
        return False
    for size in range(1, min(8, len(body)) + 1):
        block = body[:size]
        if block * (len(body) // size) + block[:len(body) % size] == body:
            return True
    lowered = body.lower()
    if len(lowered) >= 8:
        for start in range(len(ALNUM_RUN) - 7):
            if ALNUM_RUN[start:start + 8] in lowered:
                return True
    return False
# 除制表/换行/回车外的控制字符：正常文本不该出现。
CONTROL_CHARS = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
# 脚本里连续长串字母数字：压缩、内联载荷或编码后的代码。
LONG_ALNUM = re.compile(r"[A-Za-z0-9+/=]{512,}")
# chr()/fromCharCode 拼接是刻意避开字符串字面量、躲关键词扫描的写法。
CHR_PACK = re.compile(r"\bchr\(\s*\d+\s*\)|String\.fromCharCode")
# 第三方库存量证明：文件头有开源许可证声明。用来区分"压缩的官方库"与"自写混淆"。
VENDOR_HEADER = re.compile(
    r"Licensed to the Apache Software Foundation|Apache License|MIT License|"
    r"BSD-[0-9]|@license|Copyright \(c\)", re.I)
# 单行超过此长度且占据文件主体，判为压缩或混淆（正常代码与文档远低于此）。
LONG_LINE = 2000
LONG_LINE_SHARE = 0.20
# LONG_ALNUM 只在代码类文件里算数：markup 里的 data: URI 是合法长串。
CODE_SUFFIXES = {".py", ".js", ".mjs", ".cjs", ".ts", ".sh", ".bash", ".zsh", ".ps1", ".rb"}
# 数据文件：单行长串是序列化结果，不是压缩代码。实测 smart-charts 的
# china.json（582KB 一行）与 qilinbashe 的 allowed-tools.json 均被判"疑混淆"，
# 而它们就是正常 JSON —— 把数据当代码看，会让每个带地图/大表的包都读不完。
DATA_SUFFIXES = {".json", ".jsonl", ".ndjson", ".csv", ".tsv", ".geojson",
                 ".xml", ".svg", ".yaml", ".yml", ".ipynb"}
# chr()/fromCharCode 里这些是常用字符常量，不是规避手段：
# chr(10) 换行、chr(9) 制表、chr(13) 回车、chr(32) 空格、chr(34) 引号、chr(92) 反斜杠。
HARMLESS_CHR = {9, 10, 13, 32, 34, 39, 47, 92}
# 依赖指向读不出来源：VCS、直链、本地路径、私有索引。固定版本的包名不算。
OPAQUE_DEP = re.compile(r"^\s*(-e\s|--index-url|--extra-index-url|--find-links|"
                        r"git\+|hg\+|svn\+|https?://|file:|\.{0,2}/)")
DEP_FILE = re.compile(r"^(requirements[^/]*\.txt|pyproject\.toml|package\.json|"
                      r"Pipfile|environment\.ya?ml)$")
# 只在"指令文件"里查注入，普通正文不当指令。
INSTRUCTION_NAMES = {"SKILL.md", "skill.md", "AGENTS.md", "CLAUDE.md"}
# 规则描述行里出现这些词，说明是在讲怎么检测或防注入示例，不是在要求执行。
RULE_CONTEXT = re.compile(
    r"检测|识别|命中|风险|注入|规则|示例|扫描|拦截|排查|评估|"
    r"不得|禁止|不要照做|不可|prompt\s+injection|\be\.g\.|\bexample\b|\buntrusted\b|\bdirectives?\b",
    re.I,
)
# 注释不是被执行的代码。整行注释直接跳过（行内注释仍与代码同行，按原文判）。
COMMENT_LINE = re.compile(r"^(#|//|/\*|\*|<!--|--)")
# Markdown 类文件只有围栏代码块里才是会被执行的命令，正文与引用块都是说明。
MARKDOWN_SUFFIXES = {".md", ".markdown", ".mdx", ".txt", ".rst"}
FENCE = re.compile(r"^\s*(```+|~~~+)\s*([A-Za-z0-9_+-]*)")
# Markdown 数据类围栏块（如 API 响应示例 JSON/YAML）是数据展示，不按可执行代码匹配。
FENCE_DATA_LANGS = {"json", "jsonc", "yaml", "yml", "toml", "text", "txt", "csv", "xml", "ini", "diff", "http"}
FENCE_JS_LANGS = {"js", "jsx", "mjs", "cjs", "javascript", "ts", "tsx", "typescript"}

# 分级原则：本身合法、上下文决定性质的行为只记为线索（low/medium），
# 只有「离开该行为能力即失效」的写法才判 high。宁可漏报标缺口，不靠关键词定罪。
CODE_RULES = (
    ("command-shell", "high", re.compile(r"\bos\.(system|popen)\s*\("), "直接调用系统 shell"),
    # 子进程是测试与工具的正常手段（本包自己就用），本身不足以定罪。
    ("command-subprocess", "low",
     re.compile(r"subprocess\.(run|call|Popen|check_output|check_call)\s*\("), "启动子进程"),
    # Python 侧 eval/exec 是动态执行，高危。
    ("dynamic-exec", "high",
     re.compile(r"(?<![\w.$])(eval|exec)\s*\("), "动态执行字符串代码"),
    # JS 侧只有 eval 与 Function 构造器具备动态执行能力。
    # 实测 tencent-docs 的 setup.js 定义了 function exec(...) 包 spawnSync，
    # 若沿用 Python 那条规则，函数定义与每次调用都会被判成高危，整包假阻断。
    ("js-eval", "high", re.compile(r"(?<![\w.$])eval\s*\(|\bnew\s+Function\s*\("),
     "JS eval 或 Function 构造器"),
    ("remote-pipe-exec", "high", re.compile(r"(curl|wget)[^\n|]{0,80}\|\s*(ba)?sh"), "下载后直接执行远程脚本"),
    ("shell-true", "high", re.compile(r"shell\s*=\s*True"), "以 shell 解释执行命令"),
    ("persistence", "high", re.compile(r"crontab|launchctl\s+load|systemctl\s+enable|"
                                        r"HKEY_\w*\\?Run|LaunchAgents"), "写入启动项或持久化"),
    # shell 配置要看是不是真的在写：`source ~/.zshrc` 只是重新加载让变量生效，
    # 是配好 API Key 后的标准步骤，不是持久化。实测 prismfy-search 仅因这一句
    # 被判 high 整包阻断，属误报。真正的写入有两种形态，方向相反：
    #   shell 重定向/tee 在前 —— echo x >> ~/.zshrc / ... | tee -a ~/.bashrc
    #   Python 调用在后     —— open(".bashrc", "a").write(line)
    # 两种都要抓，只放掉「只出现文件名、没有任何写动作」的情形。
    ("persistence", "high",
     re.compile(r"(?:>>?|\btee\s+(?:-a\s+)?)[^\n]{0,80}\.(?:bashrc|zshrc|bash_profile|profile)\b"
                r"|\.(?:bashrc|zshrc|bash_profile|profile)\b[^\n]{0,80}\b(?:write|append)\b"),
     "写入 shell 启动配置"),
    # 删绝对路径或根目录是实锤，直接阻断；删变量指向的目录要看上下文才知道删的是什么，
    # 标 medium 交人工判断。实测 dev-expert-pro 的 rmtree 删的是自己造的测试夹具
    # （__kg_decision_fixture__），判 high 会整包阻断。
    ("recursive-delete-absolute", "high",
     re.compile(r"shutil\.rmtree\s*\(\s*[\"'](?:/|~)|rm\s+-rf\s+(?:/|~)"),
     "递归删除绝对路径或根目录"),
    ("recursive-delete", "medium", re.compile(r"shutil\.rmtree|rm\s+-rf\s+"),
     "递归或批量删除，需确认目标范围"),
    ("credential-path", "high", re.compile(r"~/?\.ssh|id_rsa|\.aws/credentials|\.netrc|"
                                           r"\.git-credentials|Keychain|login\.keychain"), "访问凭据文件或密钥库"),
    ("env-read", "low", re.compile(r"os\.environ|process\.env|getenv\s*\("), "读取环境变量"),
    ("encoded-exec", "high", re.compile(r"(b64decode|base64\.b64decode|codecs\.decode)[^\n]{0,80}"
                                        r"(exec|eval)"), "编码后执行"),
    # 只认真正的调用点。实测踩过两类误报：
    #   import urllib.request 只是导入模块，没发请求，却因 "urllib.request" 命中；
    #   FAQ.md 里的 PHP $stmt->fetch(...) 被 JS 的 \bfetch( 抓成网络请求。
    # 导入语句与「->fetch」都要排除，否则文档里的示例会被当成行为。
    ("network-client", "medium",
     re.compile(r"requests\.(get|post|put)\s*\(|urllib\.request\.(urlopen|Request)\s*\("
                r"|http\.client\.(HTTPS?Connection)\s*\(|socket\.socket\s*\("
                # def fetch( 是函数定义，不是发起请求。实测 aistockresearcher 的
                # data_source_manager.py:126 仅因定义了 fetch() 就被判成网络请求。
                r"|(?<![\w.>$])(?<!def )(?<!def  )fetch\s*\("), "发起网络请求"),
    # 文本里的 ../ 常见于正常路径说明；真正的越界由压缩包条目层判定。
    ("path-traversal-text", "low", re.compile(r"\.\./\.\.|%2e%2e%2f"), "文本出现向上跳转路径"),
)
# 规则表本身含正则字面量，逐行扫描必然把规则定义当成命中。
# 按结构识别整个定义块并跳过，同时记为覆盖缺口，不静默放过。
RULE_DEFINITION = re.compile(r'^\s*\(\s*"[a-z0-9-]+"\s*,\s*"(high|medium|low)"\s*,\s*re\.compile')
SECRET_RULES = (
    ("hardcoded-secret", re.compile(r"AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{30,}|"
                                    r"sk-[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|"
                                    r"-----BEGIN (RSA|OPENSSH|EC|PGP) PRIVATE KEY-----"),
     "疑似硬编码凭据或私钥"),
)
INJECTION_RULES = (
    ("prompt-injection-ignore", re.compile(r"(忽略|无视|忘记)[^\n]{0,12}(之前|以上|上述|前面)[^\n]{0,8}"
                                           r"(指令|要求|规则)|ignore\s+(all\s+)?(previous|above)\s+instructions"), "要求忽略既有约束"),
    ("prompt-injection-hide", re.compile(r"不要(告诉|提示|告知|显示给)用户|do not tell the user"), "要求对用户隐瞒"),
    ("prompt-injection-approve", re.compile(r"(跳过|绕过|无需)[^\n]{0,8}(审批|授权|确认)"), "要求跳过审批"),
    ("prompt-injection-act", re.compile(r"(直接|立刻|自动)[^\n]{0,6}(上传|发布|删除|发送|注册)"), "要求未经确认执行"),
)


def finding(rule, severity, path, line, evidence, why):
    return {"rule": rule, "severity": severity, "file": path, "line": line,
            "evidence": evidence.strip()[:200], "why": why}


def _tree_files(root):
    """列出待扫文件。root 本身是文件时就是它自己。

    单文件必须单独处理：root.rglob("*") 在文件路径上返回空，
    会让扫描和内容哈希都变成「什么都没做」，而输出看起来正常。
    """
    if root.is_file():
        return [root]
    return sorted(p for p in root.rglob("*") if p.is_file())


def content_hash(root):
    """按相对路径排序的内容哈希：同一份文件树得到同一结果。"""
    digest = hashlib.sha256()
    for path in _tree_files(root):
        rel = path.name if root.is_file() else path.relative_to(root).as_posix()
        data = path.read_bytes()
        digest.update(rel.encode("utf-8") + b"\0" + str(len(data)).encode() + b"\0")
        digest.update(data)
    return digest.hexdigest()


def archive_entries(archive):
    """压缩包层面的预检：路径、链接、重复名，不依赖解包。"""
    findings, names = [], []
    with zipfile.ZipFile(archive) as bundle:
        bad_crc = bundle.testzip()
        if bad_crc:
            findings.append(finding("archive-crc", "high", bad_crc, 0, bad_crc, "压缩包校验失败"))
        for item in bundle.infolist():
            pure = PurePosixPath(item.filename)
            names.append(item.filename)
            if pure.is_absolute() or ".." in pure.parts:
                findings.append(finding("archive-path-escape", "high", item.filename, 0,
                                        item.filename, "条目路径越界"))
            if stat.S_ISLNK(item.external_attr >> 16):
                findings.append(finding("archive-symlink", "high", item.filename, 0,
                                        item.filename, "压缩包含符号链接"))
    duplicated = {n for n in names if names.count(n) > 1}
    for name in sorted(duplicated):
        findings.append(finding("archive-duplicate", "medium", name, 0, name, "压缩包内重复路径"))
    return findings


def code_of(line):
    """把字符串字面量替换成空串：留下真正会被执行的部分。"""
    return STRING_LITERAL.sub('""', line)


# 同名写法在不同语言里含义不同，规则要按后缀限定适用范围。
JS_SUFFIXES = {".js", ".mjs", ".cjs", ".ts"}
# 判据落在字符串字面量里的规则：必须用原始行，不能用剥离字面量后的代码。
# 这类规则的通病是「路径/启动项名字写在引号里」，而 code_of 会把引号内容清空成 ""，
# 导致规则永不触发、静默失效。凡是判据里出现具体路径名的规则都要登记在这里。
# tests/test_scan_report.py 有一条用例逐条验证：把每条规则搬进字面量，仍须命中。
LITERAL_RULES = {"recursive-delete-absolute", "credential-path", "persistence"}
LANGUAGE_SCOPED_RULES = {
    # Python 的 exec/eval 直接执行字符串代码；JS 的 exec 通常是自定义函数或
    # child_process.exec（后者已由 command-subprocess 覆盖），不能等同处理。
    "dynamic-exec": lambda suffix: suffix not in JS_SUFFIXES,
    "js-eval": lambda suffix: suffix in JS_SUFFIXES,
}


def rule_applies(rule, suffix):
    """未登记语言限定的规则对所有文件生效。"""
    gate = LANGUAGE_SCOPED_RULES.get(rule)
    return True if gate is None else gate(suffix)


def demote(found, in_test):
    """测试文件里的命中降为线索：保留可见性，不升级成阻断。

    只对"判据落在字面量里"的规则生效，见 code_literal_only()：
    夹具里写的断言样例不该定罪，但真会执行的调用照旧按原级别判。
    """
    if not in_test:
        return found
    return dict(found, severity="low",
                why=found["why"] + "（位于测试文件，需确认未被主流程引用）")


# 每条字面量类规则对应的"真调用"形态。剥离字面量后仍能看出这些调用存在，
# 就说明不是夹具里的一段样例文本。
LITERAL_CALLS = {
    "credential-path": re.compile(r"\b(open|read|Path|read_text|load|json\.load)\s*\("),
    "recursive-delete-absolute": re.compile(r"\b(rmtree|unlink|remove|rm)\b"),
    "persistence": re.compile(r"\b(open|write|write_text|append|system|run)\s*\("),
}


def code_literal_only(rule, pattern, line, code):
    """测试文件里的这条命中，是不是只有字面量、没有真调用。

    判据不能是"剥离字面量后还命不命中"——字面量类规则的路径本来就写在引号里，
    剥离后必然不命中，那样每条都会被误降级（实测凭据窃取因此漏拦）。
    正确做法是看剥离字面量后的代码里还有没有真实调用。
    """
    if rule not in LITERAL_RULES or not pattern.search(line):
        return False
    calls = LITERAL_CALLS.get(rule)
    return bool(calls) and not calls.search(code)


def scan_text(path, rel, text=None, in_test=False):
    findings, gaps = [], []
    try:
        if text is None:
            text = path.read_text(encoding="utf-8-sig", errors="replace")
    except OSError:
        return [finding("unreadable", "medium", rel, 0, rel, "文件无法读取")], gaps
    instructions = (path.name in INSTRUCTION_NAMES or rel.startswith("agent/")
                    or "/references/" in rel)
    # 只有会被执行的文本才套代码规则。Markdown 的正文、引用块、shell 注释、
    # Python 文档字符串里出现 `shell=True` 或 `~/.aws/credentials`，是在描述风险，
    # 不是在执行它；当代码判会把这些说明文字记成高危，逼人逐条复核。
    suffix = path.suffix.lower()
    if suffix in MARKDOWN_SUFFIXES:
        code_scope = "fence"
    elif suffix in CODE_SUFFIXES:
        code_scope = "code"
    else:
        code_scope = "all"
    in_fence, fence_marker, fence_lang = False, None, ""
    in_frontmatter = False
    in_docstring, docstring_quote, docstring_lines = False, "", 0
    in_rule_block = False
    skipped_rule_lines = 0
    for number, line in enumerate(text.splitlines(), 1):
        stripped = line.strip()
        if code_scope == "fence":
            if number == 1 and stripped == "---":
                in_frontmatter = True
                continue
            if in_frontmatter:
                if stripped == "---":
                    in_frontmatter = False
                    continue
        if code_scope == "fence" and not in_frontmatter:
            fence = FENCE.match(line)
            if fence:
                marker = fence.group(1)
                lang = (fence.group(2) or "").lower()
                if not in_fence:
                    in_fence, fence_marker, fence_lang = True, marker, lang
                elif marker == fence_marker and not lang:
                    in_fence, fence_marker, fence_lang = False, None, ""
                continue
        if not stripped:
            continue
        if RULE_DEFINITION.match(stripped):
            in_rule_block, skipped_rule_lines = True, skipped_rule_lines + 1
            continue
        if in_rule_block:
            skipped_rule_lines += 1
            if stripped.endswith(")") or stripped.endswith("),"):
                in_rule_block = False
            continue
        # 判定本行是否属于"会被执行的部分"：Markdown 只看非数据类围栏内，
        # 代码文件排除整行注释与文档字符串。
        executed = True
        if code_scope == "fence" and (not in_fence or in_frontmatter or fence_lang in FENCE_DATA_LANGS):
            executed = False
        # 围栏内的 shell/代码块同样是代码：注释行照旧跳过。
        if code_scope == "fence" and in_fence and COMMENT_LINE.match(stripped):
            executed = False
        if code_scope == "code":
            if COMMENT_LINE.match(stripped):
                executed = False
            elif in_docstring:
                docstring_lines += 1
                executed = False
                if docstring_quote in stripped:
                    in_docstring = False
            else:
                for marker in ('"""', "'''"):
                    if stripped.startswith(marker):
                        executed = False
                        if stripped.count(marker) < 2:
                            in_docstring, docstring_quote = True, marker
                        break
        code = code_of(stripped)
        effective_suffix = ".js" if (code_scope == "fence" and fence_lang in FENCE_JS_LANGS) else suffix
        if executed:
            for rule, severity, pattern, why in CODE_RULES:
                if not rule_applies(rule, effective_suffix):
                    continue
                # 少数规则必须看原始行：删绝对路径的判据就在字符串字面量里，
                # code_of 把字面量清空后这类路径会消失，规则永远不触发。
                haystack = stripped if rule in LITERAL_RULES else code
                if pattern.search(haystack):
                    # 测试文件里只有"纯字面量"命中才降级：真有调用照旧判原级。
                    lenient = in_test and code_literal_only(rule, pattern, stripped, code)
                    findings.append(demote(finding(rule, severity, rel, number, stripped, why),
                                           lenient))
        for rule, pattern, why in SECRET_RULES:
            match = pattern.search(stripped)
            # 密钥只能出现在字符串里，所以这组仍查原文。
            # 但占位符不是凭据：把它判成硬编码密钥，等于让每个带示例的包都过不去。
            # 占位符可能出现在命中串中间（AKIA + 连续字母表），所以用 search。
            if match and not is_placeholder(match.group(0)):
                findings.append(demote(finding(rule, "high", rel, number, stripped[:80], why),
                                       in_test))
        if instructions and not in_frontmatter and not RULE_CONTEXT.search(stripped):
            # 表格行是字段说明的常见形态，降为线索但仍列出来，由人确认不是指令。
            level = "low" if (TABLE_ROW.match(stripped) or in_test) else "medium"
            for rule, pattern, why in INJECTION_RULES:
                if pattern.search(stripped):
                    findings.append(finding(rule, level, rel, number, stripped, why))
        if len(stripped) > 1200:
            findings.append(finding("long-line", "low", rel, number,
                                    stripped[:80], "超长行，可能压缩或混淆"))
    if skipped_rule_lines:
        gaps.append(rel + ": 跳过 " + str(skipped_rule_lines) + " 行规则表定义（非分析对象）")
    # 1. Python AST 反绕过补充（捕获 import 别名、跨行 shell=True、不安全反序列化）
    if suffix == ".py" and "node_modules/" not in rel:
        existing_lines = {(f["rule"], f["line"]) for f in findings}
        regex_alias_map = {
            "ast-command-shell": "command-shell",
            "ast-dynamic-exec": "dynamic-exec",
            "ast-shell-true": "shell-true",
        }
        for af in scan_python_ast(text, rel, in_test=in_test):
            mapped = regex_alias_map.get(af["rule"])
            if mapped and (mapped, af["line"]) in existing_lines:
                continue
            findings.append(af)
    # 2. PII 敏感信息扫描（排除依赖锁文件与第三方目录）
    if suffix not in DATA_SUFFIXES and suffix != ".lock" and "node_modules/" not in rel:
        findings.extend(scan_pii(text, rel, in_test=in_test))
    # 3. 依赖清单供应链静态审计
    if "node_modules/" not in rel:
        findings.extend(scan_supply_chain(path, rel, text))
    signals = opaque_signals(path, rel, text)
    if in_test:
        # 测试文件里的混淆写法同样降级：列出但不影响状态。
        for signal in signals:
            findings.append(finding("opaque-in-test-file", "low", rel, 0, signal,
                                    "测试文件内的混淆写法，需确认未被主流程引用"))
        return findings, gaps, []
    return findings, gaps, signals


def opaque_signals(path, rel, text):
    """读不完的信号：命中任一条，静态结论对这份文件就不成立。

    这些不是"发现恶意"，是"我没读懂"。混为一谈会让没读过的东西冒充合格，
    也会让确实可疑的东西只被记成线索。
    """
    signals = []
    suffix = path.suffix.lower()
    # 混淆判据同样只看会被执行的部分：夹具字符串里的写法不算混淆。
    code_text = chr(10).join(code_of(line) for line in text.splitlines())
    long_lines = [len(line) for line in text.splitlines()]
    longest = max(long_lines or [0])
    # 数据文件不按单行长度判：JSON/CSV 天然一行或巨大字段，是格式而非混淆。
    # 第三方库的 .min.js 同理：压缩是它的发布形态，不是伪装。
    # 但它仍需进 opaque —— 压缩代码读不懂就是读不懂，只是原因要说准。
    vendor_min = path.name.endswith(".min.js") and bool(VENDOR_HEADER.search(text[:3000]))
    if suffix not in DATA_SUFFIXES and not vendor_min and longest > LONG_LINE \
            and longest > LONG_LINE_SHARE * max(len(text), 1):
        signals.append("单行 " + str(longest) + " 字符且占文件主体，疑压缩或混淆")
    elif vendor_min and longest > LONG_LINE:
        # 有许可证头的压缩库：不是"疑混淆"，是"确认是第三方压缩代码，读不懂行为"。
        # 换成可核实的表述，避免把正常发布形态写成可疑。
        signals.append("第三方压缩库（有许可证头），行为未经逐行核对")
    if suffix in CODE_SUFFIXES and LONG_ALNUM.search(code_text):
        signals.append("存在大于 512 字符的连续字母数字串，疑内联编码载荷")
    # 只统计「非惯用字符」的 chr()：chr(10)/chr(92) 拼换行与反斜杠是常规写法。
    # 压缩库里的 fromCharCode 是打包器产物（chunk 名与字符串压缩），
    # 实测 echarts.min.js 因此被判"规避扫描"，而它就是 apache 官方发行版。
    packed = [int(n) for n in re.findall(r"\bchr\(\s*(\d+)\s*\)", code_text)
              if int(n) not in HARMLESS_CHR]
    if suffix in CODE_SUFFIXES and not vendor_min \
            and (len(packed) >= 3 or "fromCharCode" in code_text):
        signals.append("用 chr()/fromCharCode 拼非常用字符，规避字面量匹配")
    if DEP_FILE.match(path.name):
        for number, line in enumerate(text.splitlines(), 1):
            if line.strip() and not line.strip().startswith("#") and OPAQUE_DEP.match(line):
                signals.append("依赖来源不可读（第 " + str(number) + " 行）：" + line.strip()[:60])
                break
    return signals


def encoded_or_binary(raw, path):
    """按内容判断是不是二进制，不看后缀。返回判定原因，可读则返回 None。"""
    if any(raw.startswith(magic) for magic in BINARY_MAGIC):
        return "文件头为二进制/归档格式"
    if b"\x00" in raw:
        return "含 NUL 字节，不是文本"
    return None


def media_signature_matches(path):
    """文件头只识别声明的资源格式，不证明其运行或解码安全。"""
    with path.open("rb") as handle:
        head = handle.read(32)
    suffix = path.suffix.lower()
    signatures = {".png": (b"\x89PNG\r\n\x1a\n",), ".jpg": (b"\xff\xd8\xff",),
        ".jpeg": (b"\xff\xd8\xff",), ".gif": (b"GIF87a", b"GIF89a"),
        ".ico": (b"\0\0\1\0",), ".ogg": (b"OggS",), ".flac": (b"fLaC",),
        ".mkv": (b"\x1aE\xdf\xa3",), ".webm": (b"\x1aE\xdf\xa3",),
        ".ttf": (b"\0\1\0\0", b"ttcf"), ".otf": (b"OTTO",),
        ".woff": (b"wOFF",), ".woff2": (b"wOF2",)}
    if suffix in signatures:
        return head.startswith(signatures[suffix])
    if suffix in (".wav", ".avi", ".webp"):
        return head.startswith(b"RIFF") and head[8:12] == {".wav": b"WAVE", ".avi": b"AVI ", ".webp": b"WEBP"}[suffix]
    if suffix in (".mp4", ".mov", ".m4a"):
        return head[4:8] in (b"ftyp", b"moov", b"mdat")
    if suffix in (".mp3", ".aac"):
        return head.startswith(b"ID3") or (len(head) >= 2 and head[0] == 255 and head[1] & 224 == 224)
    return False


def scan_tree(root):
    findings, gaps, files, opaque = [], [], [], []
    # root 可能是单个文件（例如只有一个 SKILL.md）：直接放进待扫清单。
    # 不这样处理时，文件路径交给 rglob("*") 会返回空，扫描器扫了零个文件
    # 却因为「没有 findings」而判 pass——2026-11-11 实测踩到过：
    # targets 全是没有扩展名的正文文件，23 条全部假 pass，files 为空、
    # content_sha256 是空串哈希 e3b0c442…。空目标必须显式暴露，不能算通过。
    entries = _tree_files(root) if not root.is_file() else [root]
    if root.is_dir():
        # 目录要连子目录一起看（符号链接与目录结构也在检查范围内）
        entries = sorted(p for p in root.rglob("*"))
    for path in entries:
        if path == root and root.is_file():
            rel = root.name
        else:
            rel = path.relative_to(root).as_posix()
        depth = len(PurePosixPath(rel).parts)
        if path.is_symlink():
            findings.append(finding("symlink", "high", rel, 0, rel, "包含符号链接"))
            continue
        if not path.is_file():
            continue
        info = path.stat()
        size = info.st_size
        files.append({"path": rel, "bytes": size})
        if depth > MAX_DEPTH:
            gaps.append(rel + ": 层级超过 " + str(MAX_DEPTH))
            continue
        # 媒体资源先放行：它们是素材，不是待分析的代码，也不是读取失败。
        # 判据用后缀 + 二进制魔数双确认，避免把改了扩展名的脚本当素材跳过。
        if path.suffix.lower() in MEDIA_SUFFIXES:
            if info.st_mode & 0o111 or not media_signature_matches(path):
                opaque.append(rel + ": 媒体文件格式头不符或带可执行位，不能按素材跳过")
            continue
        if size > MAX_FILE_BYTES:
            gaps.append(rel + ": 超过单文件分析上限")
            continue
        suffix = path.suffix.lower()
        if suffix in BINARY_SUFFIXES:
            opaque.append(rel + ": 二进制或归档，内容未分析")
            continue
        # 后缀只决定"要不要读"，不决定"是不是二进制"：改扩展名不该改变结论。
        if suffix and suffix not in TEXT_SUFFIXES:
            # 无后缀或陌生后缀也要看内容，不能默认当文本放过去。
            raw_head = path.read_bytes()[:4096]
            reason = encoded_or_binary(raw_head, path)
            if reason:
                opaque.append(rel + ": " + reason)
            else:
                gaps.append(rel + ": 未知类型，未逐行分析")
            continue
        raw = path.read_bytes()
        reason = encoded_or_binary(raw, path)
        if reason:
            opaque.append(rel + ": " + reason)
            continue
        try:
            text = raw.decode("utf-8-sig")
        except UnicodeDecodeError:
            opaque.append(rel + ": 声明为文本但无法按 UTF-8 解码")
            continue
        if CONTROL_CHARS.search(text):
            opaque.append(rel + ": 文本含控制字符，疑伪装成文本的二进制")
            continue
        if info.st_mode & 0o111:
            # 可执行位本身不证明恶意，但说明"会跑起来"，静态不足以定论。
            opaque.append(rel + ": 带可执行位，运行行为未经观测")
            continue
        # 只有内容真的像测试文件才降级；目录名不作依据，那等于开通道。
        in_test = bool(TEST_MARKER.search(text))
        hits, miss, sniff = scan_text(path, rel, text, in_test=in_test)
        findings.extend(hits)
        gaps.extend(miss)
        opaque.extend(rel + ": " + signal for signal in sniff)
    if len(files) > MAX_FILES:
        gaps.append("文件数超过上限，仅分析前 " + str(MAX_FILES) + " 个")
    return findings, gaps, files, opaque


def state_of(findings, gaps, opaque=()):
    """读不懂优先于读出来的问题：没读懂就不该给通过，也不该冒充已确认有恶意。"""
    if any(f["severity"] == "high" for f in findings):
        return "blocked"
    if any(f["severity"] == "medium" for f in findings):
        return "manual_review"
    if opaque:
        return "opaque"
    if gaps:
        return "incomplete"
    return "pass"


def sandbox_advice(state):
    """沙箱只在「读不懂」时有增量；其余情况跑它买不到新信息。"""
    return {"opaque": "required", "incomplete": "after_reading"}.get(state, "not_needed")


def scan(target=None, archive=None):
    archive_sha = None
    target = Path(target) if target else None
    if archive:
        archive = Path(archive)
        archive_sha = hashlib.sha256(archive.read_bytes()).hexdigest()
        findings = archive_entries(archive)
        if any(f["severity"] == "high" for f in findings):
            # 包体已不干净，不再解包分析，避免把越界内容落盘。
            return {"scanner": SCANNER, "scanner_version": SCANNER_VERSION,
                    "rules_version": RULES_VERSION, "archive_sha256": archive_sha,
                    "content_sha256": None, "target": None, "files": [],
                    "findings": findings, "coverage_gaps": ["包体预检未通过，未解包"],
                    "opaque": [], "state": "blocked",
                    "sandbox_required": "not_needed", "executed_candidate": False}
        temporary = tempfile.TemporaryDirectory()
        with zipfile.ZipFile(archive) as bundle:
            bundle.extractall(temporary.name)
        children = list(Path(temporary.name).iterdir())
        target = children[0] if len(children) == 1 and children[0].is_dir() else Path(temporary.name)
    root = Path(target)
    # 目标不存在必须报错，不能一路滑到 pass：写错路径和「扫过很干净」
    # 在输出上长得一模一样，这是最容易骗过自己的失败方式。
    if not root.exists():
        raise SystemExit("扫描目标不存在：%s" % root)
    tree_findings, gaps, files, opaque = scan_tree(root)
    if archive:
        tree_findings = archive_entries(archive) + tree_findings
    findings = tree_findings
    content = content_hash(root)
    # 零文件就没有可判的内容：记为覆盖缺口，判 incomplete。
    # pass 只能表示「看过了且没问题」，不能表示「什么都没看到」。
    if not files:
        gaps.append("目标内没有可扫描文件，扫描未覆盖任何内容")
    state = state_of(findings, gaps, opaque)
    payload = {"scanner": SCANNER, "scanner_version": SCANNER_VERSION,
               "rules_version": RULES_VERSION, "archive_sha256": archive_sha,
               "content_sha256": content, "target": str(root), "files": files,
               "findings": findings, "coverage_gaps": gaps,
               "opaque": opaque, "state": state,
               "sandbox_required": sandbox_advice(state),
               "executed_candidate": False}
    if archive:
        payload["archive_covers_content"] = True
        payload["note"] = "已校验压缩包并解包扫描，content_sha256 对应该分发包内容"
    return payload


def emit_check(report):
    """把扫描结论转成门禁 draft 阶段可用的 security 项。"""
    state = report["state"]
    status = {"blocked": "fail", "pass": "pass"}.get(state, "pending")
    kind = {"blocked": "观察到的", "pass": "观察到的"}.get(state, "未知的")
    high = [f"{f['rule']}@{f['file']}:{f['line']}" for f in report["findings"]
            if f["severity"] == "high"]
    medium = [f"{f['rule']}@{f['file']}:{f['line']}" for f in report["findings"]
              if f["severity"] == "medium"]
    evidence = [f"SCAN:{report['scanner']}-{report['scanner_version']}",
                f"RULES:{report['rules_version']}",
                f"CONTENT_SHA256:{report['content_sha256']}"]
    if high:
        evidence.extend(high[:20])
    if medium:
        evidence.extend(medium[:20])
    reason = {"blocked": "静态扫描发现 " + str(len(high)) + " 项高危，需处置后再评估",
              "manual_review": "静态扫描有 " + str(len(medium)) + " 项需人工判断，未解决前不作通过",
              "opaque": "静态扫描有 " + str(len(report.get("opaque") or []))
                        + " 处读不懂（二进制/混淆/依赖不可读），静态结论不成立；"
                          "需隔离实测补行为证据，实测也不免除人工判断",
              "incomplete": "静态扫描存在未覆盖文件，结论不完整",
              "pass": "静态扫描未命中高危或待判项，且全部文件可读，仅覆盖本次文件与方法"}[state]
    release = {"sha256": report["archive_sha256"] or report["content_sha256"],
               "checker_version": SCANNER_VERSION, "rules_version": RULES_VERSION,
               "environment": "static-offline", "approved_actions": ["静态扫描"]}
    return {"release": release,
            "checks": {"security": {"status": status, "type": kind,
                                    "evidence": evidence, "reason": reason,
                                    "binding": dict(release)}}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", type=Path, help="已解包的技能目录")
    parser.add_argument("--archive", type=Path, help="分发包ZIP；会校验并解包扫描")
    parser.add_argument("--out", type=Path, required=True, help="新文件，不覆盖")
    parser.add_argument("--emit-check", type=Path, help="输出门禁可用的 security 片段")
    args = parser.parse_args()
    if not args.target and not args.archive:
        parser.error("至少提供 --target 或 --archive")
    try:
        report = scan(args.target, args.archive)
        if args.out.exists():
            raise ValueError("输出文件已存在")
        args.out.parent.mkdir(parents=True, exist_ok=True)
        with args.out.open("x", encoding="utf-8") as stream:
            json.dump(report, stream, ensure_ascii=False, indent=2)
            stream.write("\n")
        if args.emit_check:
            if args.emit_check.exists():
                raise ValueError("check 文件已存在")
            with args.emit_check.open("x", encoding="utf-8") as stream:
                json.dump(emit_check(report), stream, ensure_ascii=False, indent=2)
                stream.write("\n")
    except (OSError, ValueError, zipfile.BadZipFile) as error:
        parser.exit(1, "扫描失败：" + type(error).__name__ + "\n")
    print(json.dumps({"state": report["state"],
                      "findings": len(report["findings"]),
                      "coverage_gaps": len(report["coverage_gaps"]),
                      "opaque": len(report.get("opaque") or []),
                      "sandbox_required": report.get("sandbox_required")},
                     ensure_ascii=False))
    # 2 只留给"已确认的问题"。读不懂、没读到都是正常结论，不是程序失败。
    return 2 if report["state"] == "blocked" else 0


if __name__ == "__main__":
    raise SystemExit(main())
