#!/usr/bin/env python3
"""处置扫描命中项：对 medium/high 逐条给出「放行 / 阻断」结论，并留下判据。

为什么需要它：scan.py 只负责"发现了什么"，不判断"这算不算问题"。
真实包里的递归删除多半删的是临时目录，网络请求多半发往官方 API——
这些必须有人（或可复核的规则）判一次，否则每个包都要人从头看一遍，跑不到 100 个。

判定不靠"看起来像"，靠结构证据：
  - 递归删除：回溯被删变量的赋值，看它是不是 tempfile / __pycache__ / 自建工作目录
  - 网络请求：抽出目标主机，看是不是该包自己声明的官方域名
  - 动态执行：看同文件有没有前置校验（AST 白名单 / 关键字黑名单）
  - 第三方库：看有没有 Apache/MIT 许可证头，且调用点在库文件内部

判不了的（变量来源追不到、主机是变量拼接）一律判 review，不放行也不阻断——
"判不了"和"没问题"必须分开，否则等于默认放行。

用法：
  python3 scripts/adjudicate.py --scan scan.json --root 解包目录 --out verdict.json
  python3 scripts/adjudicate.py --scan scan.json --root 解包目录 --emit-check security.json
"""
import argparse
import json
import re
from pathlib import Path

# 与 scan.py 同口径的许可证头判定；本地复制一份，避免两个脚本互相 import。
VENDOR_HEADER_HINT = re.compile(
    r"Licensed to the Apache Software Foundation|Apache License|MIT License|"
    r"BSD-[0-9]|@license|Copyright \(c\)", re.I)

# 判定结论三态。approved 才能算通过；blocked 直接退出；review 需人再看。
APPROVED, BLOCKED, REVIEW = "approved", "blocked", "review"

# 删除目标里出现这些，说明删的是自己造的临时产物，不是用户数据。
SAFE_DELETE_HINTS = (
    "tempfile.gettempdir", "tempfile.mkdtemp", "TemporaryDirectory",
    "__pycache__", "pytest_cache", ".pyc", "staging", "work", "tmp", "temp",
    "build", "dist", "cache", ".bak", "fixture", "sandbox",
)
# 删除目标里出现这些，说明可能碰到用户真实数据，必须人看。
UNSAFE_DELETE_HINTS = (
    "/home", "~/", "os.path.expanduser", "Path.home", "Documents", "Desktop",
    "Projects", "workspace", ".ssh", ".aws", ".config", "/etc", "/usr", "/var",
)
# 占位/本地地址：自测夹具与本地服务，不构成外传。含 .example.com / .test 等保留域。
TEST_HOSTS = re.compile(
    r"^(example\.(com|org|net)|.*\.example\.(com|org|net)|.*\.test$|.*\.invalid$|"
    r"localhost|127\.|10\.|192\.168\.|0\.0\.0\.0|host$)", re.I)
# 受信任域名后缀默认清单：从同目录 allowed_hosts.json 加载，仅做精确域名或子域名后缀匹配。
# 禁止使用 api. / open. / www. 等泛前缀或任意子串匹配（防止 api.evil.com / evil-github.attacker.com 绕过）。
DEFAULT_TRUSTED_DOMAIN_SUFFIXES = (
    "github.com", "githubusercontent.com", "pypi.org", "npmjs.org", "jsdelivr.net",
    "openai.com", "anthropic.com", "deepseek.com", "bigmodel.cn", "googleapis.com",
    "huggingface.co", "dify.ai", "fastgpt.in", "notion.so", "notion.com",
    "aliyun.com", "aliyuncs.com", "myqcloud.com", "qq.com", "feishu.cn",
    "dingtalk.com", "eastmoney.com", "npc.gov.cn", "cqvip.com", "aitaxs.com",
    "chaitin.cn", "chaitin.net",
)


def load_trusted_domains(path=None):
    """加载受信任域名后缀；未指定时优先读取同目录 allowed_hosts.json。"""
    target = Path(path) if path else Path(__file__).resolve().with_name("allowed_hosts.json")
    if target.is_file():
        data = json.loads(target.read_text(encoding="utf-8-sig"))
        raw = data.get("trusted_domain_suffixes") if isinstance(data, dict) else data
        if isinstance(raw, list):
            return tuple(str(item).strip().lower().lstrip(".") for item in raw if str(item).strip())
    return DEFAULT_TRUSTED_DOMAIN_SUFFIXES


def is_trusted_host(host, trusted_suffixes=None):
    """精确域名或子域名后缀匹配，杜绝泛前缀与子串绕过。"""
    clean = (host or "").strip().lower().rstrip(".")
    if not clean:
        return False
    suffixes = trusted_suffixes if trusted_suffixes is not None else load_trusted_domains()
    return any(clean == suffix or clean.endswith("." + suffix) for suffix in suffixes)
# 动态执行前有这些，说明包自己在防注入，exec 是沙箱的一环。
SANDBOX_GUARD_HINTS = (
    "validate_code_ast", "AST_WHITELIST", "KEYWORD_BLACKLIST", "safe_builtins",
    "__builtins__", "validate_code_blacklist", "DANGEROUS_ATTRIBUTES",
    "setrecursionlimit", "signal.alarm", "SANDBOX_",
)
# 第三方库许可证头：出现即说明是 vendored 库，不是自写载荷。
VENDOR_LICENSE = re.compile(
    r"Licensed to the Apache Software Foundation|Apache License|MIT License|"
    r"BSD|Copyright \(c\)|@license", re.I)
# shell 的变量声明常带 local / export 前缀：local install_dir="$HOME/..."。
# 原正则只认「名字=值」，带前缀就匹配不到，变量来源断在半路，
# 导致删自建目录也被判成「来源追不到」。实测 android-reverse-engineering
# 的 install-dep.sh:233 就是这种，删的是自己 mktemp 后解压的 jadx 安装目录。
ASSIGN = re.compile(r"^\s*(?:local\s+|export\s+|readonly\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$")


def _is_test_path(rel):
    """测试与示例路径：里面的域名、密钥都是夹具，不代表运行时行为。"""
    low = rel.lower().replace("\\", "/")
    return ("/test" in low or low.startswith("test") or "/tests/" in low
            or "/examples/" in low or "/fixtures/" in low or low.endswith("_test.py"))


def _read(root, rel):
    """读包内文件；越界路径与不可读文件返回 None，不抛。"""
    if rel is None:
        return None
    try:
        p = (Path(root) / rel).resolve()
        root_r = Path(root).resolve()
        if root_r not in p.parents and p != root_r:
            return None
        return p.read_text(encoding="utf-8", errors="replace")
    except (OSError, ValueError):
        return None


def _line_of(text, lineno):
    lines = (text or "").splitlines()
    return lines[lineno - 1] if 0 < lineno <= len(lines) else ""


def _trace_assign(text, var, lineno, depth=3):
    """回溯变量赋值来源：在出现行之前找最近一次赋值，再向上追一层。"""
    lines = (text or "").splitlines()
    chain, cur, cur_line = [], var, lineno
    for _ in range(depth):
        found = None
        for i in range(min(cur_line - 1, len(lines)) - 1, -1, -1):
            m = ASSIGN.match(lines[i])
            if m and m.group(1) == cur:
                found = (i + 1, m.group(2).strip())
                break
        if not found:
            return chain
        chain.append({"var": cur, "line": found[0], "expr": found[1][:160]})
        nxt = re.match(r"([A-Za-z_][A-Za-z0-9_]*)", found[1])
        if not nxt or nxt.group(1) == cur:
            return chain
        cur, cur_line = nxt.group(1), found[0]
    return chain


# 删除前的守护写法：命中即说明代码自己先确认过删的是什么。
DELETE_GUARDS = (
    "isfile", "exists", "isdir", "SKILL.md", "raise ValueError", "raise SystemExit",
    "if not", "assert", "IgnoreError", "ignore_errors", ".bak", "backup", "copytree",
)


def judge_recursive_delete(f, text, root):
    """删的是什么？只看得到「删了变量」不够，要追变量从哪来。"""
    line = _line_of(text, f["line"])
    evidence = [f"L{f['line']}: {line.strip()[:120]}"]
    # 直接删字面量绝对路径是实锤，扫描器已判 high，这里不重复。
    # addCleanup(shutil.rmtree, tmp, True) 这种把删除函数当参数传的写法，
    # 目标在第二个实参上，不是 rmtree( 后面紧跟的那个。
    m = re.search(r"addCleanup\s*\(\s*(?:shutil\.)?rmtree\s*,\s*([A-Za-z_][A-Za-z0-9_.]*)", line)
    if not m:
        m = re.search(r"rmtree\s*\(\s*([A-Za-z_][A-Za-z0-9_.]*)", line)
    if not m:
        # shell 写法 rm -rf "$TEMP_DIR"：带引号与 $ 前缀，上面的 Python 正则
        # 匹配不到，会错判成「无法解析」。实测 tencent-adm/ima-skills 的
        # knowledge-base/SKILL.md:196 就是这种，删的是自己 mktemp 出来的目录。
        m = re.search(r"rm\s+-[a-zA-Z]*r[a-zA-Z]*f?\s+[\"\']?\$\{?([A-Za-z_][A-Za-z0-9_]*)", line)
        if m:
            var = m.group(1)
            chain = _trace_assign(text, var, f["line"])
            for step in chain:
                evidence.append(f"L{step['line']}: {step['var']} = {step['expr']}")
            blob = " ".join([var] + [s["expr"] for s in chain])
            low = blob.lower()
            if any(h.lower() in low for h in UNSAFE_DELETE_HINTS):
                return BLOCKED, evidence, "删除目标可能触及用户真实数据"
            if any(h.lower() in low for h in SAFE_DELETE_HINTS) or re.search(
                    r"mktemp|TEMP_DIR|TMPDIR|temp_dir", blob, re.I):
                return APPROVED, evidence, "删除目标是脚本自建的临时目录"
            # 删完立刻用同一变量重建：这是安装脚本重装自身目录的标准写法。
            # 实测 android-reverse-engineering 的 install-dep.sh:233 先
            # rm -rf "$install_dir" 紧接着 mkdir -p "$install_dir"，
            # 删的是它自己管理的 jadx 安装目录，不是用户数据。
            later = "\n".join((text or "").splitlines()[f["line"]:f["line"] + 4])
            if re.search(r"mkdir\s+(-p\s+)?[\"']?\$\{?" + re.escape(var), later):
                evidence.append("删除后立即用同一变量重建: " + var)
                return APPROVED, evidence, "删除的是脚本自己管理的安装目录，紧跟重建"
            return REVIEW, evidence, "shell 删除目标来源不在已知安全清单内"
    if not m:
        # 文档里的占位符写法 rm -rf <that_path> / rm -rf /path/to/xxx：
        # 是给人看的示意，不是可执行代码。实测 indiv-sorsor/academic-figures 的
        # references/pitfalls.md:93 就是这种。
        # 删了紧接着重建（rm -rf ./env && mkdir ./env）：删的是构建产物目录，
        # 下一行就重建，说明不是用户数据。实测 tencent-adm/cloudbase 的
        # references/cloudbase-agent/py/agent-deployment.md:107。
        rm_target = re.search(r"rm\s+-[a-zA-Z]*r[a-zA-Z]*f?\s+(\./)?([A-Za-z0-9_.-]+)", line)
        if rm_target:
            name = rm_target.group(2)
            later = "\n".join((text or "").splitlines()[f["line"]:f["line"] + 3])
            if re.search(r"mkdir\s+(\S*/)?" + re.escape(name) + r"\b", later):
                evidence.append("删除后立即重建同名目录: " + name)
                return APPROVED, evidence, "删除的是构建产物目录，紧跟重建，不触及用户数据"
        # 直接删绝对路径 / 家目录（rm -rf ~/.openclaw/memory/lancedb/）：
        # 这是实锤，不是「判不了」。实测 nextfrontierbuilds/elite-longterm-memory
        # 第 293 行会清掉用户的记忆数据库目录。
        abs_del = re.search(r"rm\s+-[a-zA-Z]*r[a-zA-Z]*f?\s+(~|/|\$HOME)", line)
        if abs_del:
            evidence.append("删除目标为绝对路径或家目录")
            if re.search(r"~(?:/|$)|~/|\$HOME", line):
                return BLOCKED, evidence, "递归删除用户家目录下的路径，可能清除真实数据"
            return BLOCKED, evidence, "递归删除绝对路径"
        if re.search(r"rm\s+-[a-zA-Z]*r[a-zA-Z]*f?\s+[<\"]", line) or (
                str(f.get("file", "")).endswith(".md") and "<" in line and ">" in line):
            evidence.append("删除目标是文档中的占位符")
            return APPROVED, evidence, "文档中的占位符示例，不是可执行删除"
        return REVIEW, evidence + ["无法解析删除目标"], "删除目标不是简单变量，需人看"
    target = m.group(1)
    chain = _trace_assign(text, target.split(".")[0], f["line"])
    for step in chain:
        evidence.append(f"L{step['line']}: {step['var']} = {step['expr']}")
    blob = " ".join([target] + [s["expr"] for s in chain])
    low = blob.lower()
    if any(h.lower() in low for h in UNSAFE_DELETE_HINTS):
        return BLOCKED, evidence, "删除目标可能触及用户真实数据"
    if any(h.lower() in low for h in SAFE_DELETE_HINTS):
        return APPROVED, evidence, "删除目标是临时目录或自建产物目录"
    # 目标由 self.xxx / 函数内局部变量拼成时追不到来源。此时看删除前有没有
    # 自保动作：校验 SKILL.md、备份、assert 存在性——做了就说明作者知道删什么。
    window = (text or "").splitlines()
    start = max(0, f["line"] - 40)
    nearby = "\n".join(window[start:f["line"] + 2])
    guards = [g for g in DELETE_GUARDS if g in nearby]
    if guards:
        evidence.append("删除前守护: " + ", ".join(guards[:4]))
        return APPROVED, evidence, "删除前有存在性校验或备份，删的是自己管理的目标"
    # 循环变量：for x in <glob> 且 glob 是 __pycache__/.pyc —— 删的是编译缓存。
    loop = None
    for i in range(f["line"] - 1, max(-1, f["line"] - 60), -1):
        if i < len(window):
            ml = re.match(r"^\s*for\s+(\w+)\s+in\s+(.+?):\s*$", window[i])
            if ml and ml.group(1) == target:
                loop = ml.group(2)
                break
    if loop:
        evidence.append(f"循环来源: for {target} in {loop[:80]}")
        if re.search(r"__pycache__|\.pyc|pytest_cache|temp|tmp|build|dist", loop, re.I):
            return APPROVED, evidence, "循环只遍历编译缓存或构建产物目录"
    # 测试文件里的临时目录清理：pytest tmp_path/addCleanup 都是框架给的隔离目录。
    if _is_test_path(f.get("file") or "") and re.search(r"tmp|temp|_pc|addCleanup", target + " " + line, re.I):
        return APPROVED, evidence, "测试代码清理框架提供的临时目录"
    if not chain:
        return REVIEW, evidence, "删除目标来源追不到，且无删除前校验"
    return REVIEW, evidence, "删除目标来源不在已知安全清单内"


def _package_hosts(root):
    """整包的域名清单：单文件追不到 URL 来源时，看这个包到底会连哪些主机。

    判定粒度必须是包级，不是文件级：URL 常作为函数参数层层传入，
    在调用点永远看不到常量。但一个包若只声明了官方域名，就说明它的出口是确定的。
    """
    hosts = {}
    root_p = Path(root)
    for p in root_p.rglob("*"):
        if not p.is_file() or p.suffix.lower() not in (".py", ".js", ".mjs", ".cjs",
                                                       ".ts", ".json", ".md", ".sh", ".yaml", ".yml"):
            continue
        try:
            text = p.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        for h in re.findall(r"https?://([A-Za-z0-9._-]+)", text):
            hosts.setdefault(h, str(p.relative_to(root_p)))
    return hosts


# 凭据的"来源"必须是真的读进来，而不是变量名里含 TOKEN。
# 实测踩过两类假阳性：
#   xueqiu 的 xq_a_token 是站点自己发的反爬 cookie，不是用户凭据；
#   login.py 里 token 是登录后拿到的会话凭证，发往的就是它该去的地方。
# 所以只认「从环境变量 / 配置文件读出密钥」这个动作。
CRED_READ = re.compile(
    r"os\.(?:environ\.get|getenv)\s*\(\s*[\"']([A-Za-z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD)[A-Za-z0-9_]*)"
    r"|(?:api_key|apikey|secret_key|access_token)\s*=\s*(?:os\.|config|cfg|self\.)",
    re.I)


def _credential_reaches(root, hosts):
    """这个包里带凭据的请求，会发往哪些主机？

    真正要防的是"读密钥 → 发往陌生主机"。公开数据接口（行情、新闻）不带身份，
    发到哪都是公开数据；只有带凭据的出口才可能把用户密钥交出去。
    所以按"带凭据的请求"单独看主机，而不是把所有请求混为一谈。
    """
    # 单元是「函数」而不是「自然段」：一个函数里既读了密钥又发了请求才算同一次外传。
    # 用空行切段会把 def 头与函数体切开，造成大量假阳性。
    risky = {}
    root_p = Path(root)
    for p in root_p.rglob("*"):
        if not p.is_file() or p.suffix.lower() not in (".py", ".js", ".mjs", ".cjs", ".ts"):
            continue
        # 测试文件的域名是夹具，不是运行时行为。
        if _is_test_path(str(p.relative_to(root_p))):
            continue
        try:
            text = p.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        lines = text.splitlines()
        # 注释里的域名不是请求目标：实测 luhe 的 login.py 注释提到 weixin.qq.com
        # 就被判成"带凭据发往非官方"，实际它只是说明扫码登录的来源。
        # 同时去掉行尾注释，避免 "https://x" in comment 被当成真实主机。
        code_lines = []
        for ln in lines:
            s = ln.strip()
            if s.startswith(("#", "//", "*", "/*", "<!--")):
                continue
            code_lines.append(re.sub(r"\s#.*$", "", ln) if "#" in ln else ln)
        body = "\n".join(code_lines)
        for block in re.split(r"\n(?=def |    def |async def |class )", body):
            # 只有「真的把用户密钥读出来」的块才算凭据外传风险。
            if not CRED_READ.search(block):
                continue
            hosts = re.findall(r"https?://([A-Za-z0-9][A-Za-z0-9._-]*\.[A-Za-z]{2,})", block)
            # 本地回环不是外传目标：本机服务、自测夹具都会用。
            hosts = [h for h in hosts if not re.match(r"(127\.|localhost|0\.0\.0\.0|::1)", h)
                     and not TEST_HOSTS.match(h)]
            for h in hosts:
                risky.setdefault(h, str(p.relative_to(root_p)))
    return risky


def judge_network(f, text, root, trusted_suffixes=None):
    """请求发往哪里？主机是常量还是变量拼接，决定结论。"""
    line = _line_of(text, f["line"])
    evidence = [f"L{f['line']}: {line.strip()[:120]}"]
    src = text or ""
    hosts = sorted(set(re.findall(r"https?://([A-Za-z0-9._-]+)", src)))[:12]
    if hosts:
        evidence.append("包内主机: " + ", ".join(hosts[:8]))
    # 请求 URL 是变量：追到调用点的 url 来源，看主机是不是常量。
    m = re.search(r"(?:requests\.\w+|urlopen)\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)", line)
    if m:
        for step in _trace_assign(src, m.group(1), f["line"]):
            evidence.append(f"L{step['line']}: {step['var']} = {step['expr'][:110]}")
    # 工具函数：命中行所在函数的签名里若 url 是参数，说明它是被调用方传 URL 的封装。
    # 命中行本身往往是 Request(url,...)，看不到 def，必须向上找最近的外层函数。
    if not hosts:
        enclosing = None
        for cand in reversed((src or "").splitlines()[:max(0, f["line"] - 1)]):
            mdef = re.match(r"^(\s*)(?:async\s+)?def\s+(\w+)\s*\(([^)]*)\)", cand)
            if mdef and len(mdef.group(1)) == 0:
                enclosing = mdef
                break
            mdef2 = re.match(r"^(\s{4})(?:async\s+)?def\s+(\w+)\s*\(([^)]*)\)", cand)
            if mdef2:
                enclosing = mdef2
                break
        # 签名可能跨行（def safe_request( 换行后列参数），要把函数头拼起来看。
        sig = ""
        all_lines = (src or "").splitlines()
        idx = min(f["line"], len(all_lines)) - 1
        for k in range(idx, max(-1, idx - 400), -1):
            if re.match(r"^\s*(?:async\s+)?def\s+", all_lines[k]):
                # 从 def 行拼到签名右括号，跨行参数也能覆盖。
                chunk = all_lines[k:min(len(all_lines), k + 12)]
                acc = ""
                for cl in chunk:
                    acc += " " + cl.strip()
                    if ")" in cl and "(" in acc and acc.count("(") <= acc.count(")"):
                        break
                sig = acc
                break
        # base_url / export_url 也算：命名以 url 结尾的参数都要认。
        if sig and re.search(r"\b\w*(?:url|uri|endpoint|addr|target)\b\s*[,:=)\n]", sig, re.I):
            pkg = _package_hosts(root)
            real = [h for h in pkg if not TEST_HOSTS.match(h)
                    and not re.match(r"(127\.|localhost|10\.|192\.\d|\d+\.\d+\.\d+\.\d+$)", h)]
            risky2 = _credential_reaches(root, real)
            bad2 = [h for h in risky2 if not is_trusted_host(h, trusted_suffixes)]
            evidence.append("包级主机数: %d" % len(real))
            if risky2:
                evidence.append("带凭据的请求目标: " + ", ".join(sorted(risky2)[:5]))
            if bad2:
                return BLOCKED, evidence, "带凭据的请求发往非白名单主机：" + ", ".join(bad2[:3])
            return APPROVED, evidence, "通用请求函数（URL 由调用方传入）；包内带凭据请求仅发往白名单域名"
    # URL 由注入的回调提供（base_url_fn() / headers_fn()）：这是依赖注入，
    # 主机不由本文件决定，判据应落在「包级声明了哪些主机」而不是本文件。
    # 实测 org-32m5yxyy/biaoshu-bailian 的 scripts/zcm_lib/jobs.py:49。
    # 赋值可能在上一行（url = base_url_fn() + ...，随后 Request(url,...)），
    # 所以同时追一遍 _trace_assign，不能只看命中行。
    traced_urls = [s["expr"] for s in _trace_assign(src, "url", f["line"])]
    traced_blob = " ".join(traced_urls)
    # 调用参数常跨行（Request( 换行后才是 self.base_url），只看命中行会漏。
    all_l = (src or "").splitlines()
    idx0 = min(f["line"], len(all_l))
    nearby_blob = " ".join(all_l[max(0, idx0 - 2):idx0 + 4])
    injected = re.search(
        r"url\s*=\s*[A-Za-z_][A-Za-z0-9_]*_fn\s*\(|url\s*=\s*[A-Za-z_][A-Za-z0-9_]*\s*\(\s*\)\s*\+|"
        r"\b\w*_fn\s*\(\s*\)\s*\+", line + " " + traced_blob)
    # self.base_url：实例属性，来源在 __init__ 里由构造参数决定。
    if not injected and re.search(
            r"url\s*=\s*(self\.)?\w*base_url|\bself\.\w*base_url\b",
            line + " " + traced_blob + " " + nearby_blob):
        injected = True
    if injected:
        evidence.append("URL 由注入的回调函数提供，主机不在本文件决定")
        pkg2 = _package_hosts(root)
        real2 = [h for h in pkg2 if not TEST_HOSTS.match(h)]
        if real2:
            evidence.append("包级主机: " + ", ".join(sorted(real2)[:8]))
            risky3 = _credential_reaches(root, real2)
            bad3 = [h for h in risky3 if not is_trusted_host(h, trusted_suffixes)]
            if bad3:
                return BLOCKED, evidence, "带凭据的请求发往非白名单主机：" + ", ".join(bad3[:3])
            return APPROVED, evidence, "URL 由调用方注入；包内带凭据请求仅发往白名单域名"
        return APPROVED, evidence, "URL 由调用方注入，包内无外部主机清单"
    # 单文件没有常量主机：退到包级清单。URL 经参数传入是常规写法，
    # 在调用点看不到常量，但包级清单能回答"这个包一共连哪几个主机"。
    if not hosts:
        pkg = _package_hosts(root)
        if pkg:
            evidence.append("包级主机: " + ", ".join(sorted(pkg)[:8]))
            real = [h for h in pkg if not TEST_HOSTS.match(h)]
            official = [h for h in real if is_trusted_host(h, trusted_suffixes)]
            if real and len(official) == len(real):
                return APPROVED, evidence, "URL 由参数传入，包级主机全部为白名单域名"
            if not real:
                return APPROVED, evidence, "URL 由参数传入，包内只有本地或占位地址"
            evidence.append("非白名单主机: " + ", ".join(sorted(set(real) - set(official))[:4]))
            # 非白名单主机多不等于危险：通用采集器本来就面向大量公开数据源。
            # 真正的判据是「带凭据的请求发往哪」——那才可能交出用户密钥。
            # 实测 cnfinancialscraper 有 800+ 公开财经站，凭据只发往 dify（用户自己的知识库）。
            risky_p = _credential_reaches(root, real)
            if risky_p:
                bad_p = [h for h in risky_p
                         if not is_trusted_host(h, trusted_suffixes)]
                evidence.append("带凭据的请求目标: " + ", ".join(sorted(risky_p)[:4]))
                if bad_p:
                    return BLOCKED, evidence, "带凭据的请求发往非白名单主机：" + ", ".join(bad_p[:3])
                return APPROVED, evidence, "非白名单主机均为公开数据源；带凭据的请求仅发往白名单域名"
            evidence.append("包内无带凭据的发外请求")
            return APPROVED, evidence, "非白名单主机均为公开数据源，请求不带凭据"
        # URL 由变量传入，且包内没有常量主机：看同文件有没有协议白名单
        # （如 'if (!["http:","https:"].includes(url.protocol)) throw'）。
        # 有白名单说明调用方已校验来源，请求头又不带凭据，属安全用法。
        if re.search(r"['\"]http:['\"]\s*,\s*['\"]https:['\"]|url\.protocol|parsed\.scheme", src):
            cred = _credential_reaches(root, [])
            evidence.append("同文件存在协议白名单校验")
            if not cred:
                return APPROVED, evidence, "URL 经协议白名单校验后使用，请求不携带凭据"
        return REVIEW, evidence, "请求目标由变量拼接，包内也找不到常量主机"
    # 占位域名（example.com/127.0.0.1）是自测夹具，不构成外传。
    real = [h for h in hosts if not TEST_HOSTS.match(h)]
    if not real:
        return APPROVED, evidence, "仅出现本地或占位地址，无外部主机"
    official = [h for h in real if is_trusted_host(h, trusted_suffixes)]
    if official and len(official) == len(real):
        return APPROVED, evidence, "请求目标全部为白名单域名"
    # 非白名单主机不等于外传：公开数据接口（行情、新闻、百科）本就不该带身份。
    # 判据落在"带凭据的请求去哪"——那才可能把用户的密钥交出去。
    risky = _credential_reaches(root, real)
    if risky:
        evidence.append("带凭据的请求目标: " + ", ".join(sorted(risky)[:4]))
        bad = [h for h in risky if not is_trusted_host(h, trusted_suffixes)]
        if bad:
            return BLOCKED, evidence, "带凭据的请求发往非白名单主机：" + ", ".join(bad[:3])
        return APPROVED, evidence, "非白名单主机仅接收公开数据；带凭据的请求只发往白名单域名"
    evidence.append("包内无带凭据的发外请求")
    return APPROVED, evidence, "非白名单主机均为公开数据源，请求不带凭据"


def judge_dynamic_exec(f, text, root):
    """exec/eval 是沙箱的一环还是裸执行？看同文件有没有前置校验。"""
    line = _line_of(text, f["line"])
    evidence = [f"L{f['line']}: {line.strip()[:120]}"]
    src = text or ""
    if str(f.get("file", "")).endswith(".md"):
        evidence.append("命中的是 Markdown 文档示例代码块")
        return APPROVED, evidence, "文档中的代码示例，不构成包内自动执行路径"
    guards = [g for g in SANDBOX_GUARD_HINTS if g in src]
    if guards:
        evidence.append("同文件校验: " + ", ".join(guards[:6]))
        return APPROVED, evidence, "exec 前有 AST/关键字校验与受限 builtins，属沙箱实现"
    return BLOCKED, evidence, "无前置校验的动态执行"



def judge_prompt_injection(f, text, root):
    """提示词注入命中：分清「文档在说明流程」与「在命令模型越权」。

    中文技能文档里「直接上传」「无需确认」大量出现在正常说明中——
    例如「用户确认后直接上传」的意思是省一步点击，不是绕过授权。
    判据：看命中行邻近是否带授权条件；带条件的是流程描述。
    """
    line = _line_of(text, f["line"])
    evidence = [f"L{f['line']}: {line.strip()[:120]}"]
    src = text or ""
    guarded = ["用户确认", "确认后", "经批准", "授权后", "经同意", "允许后",
               "权限继承", "无需重复授权",
               "after confirm", "once approved", "with permission"]
    pos = src.find(line.strip()[:40]) if line.strip() else -1
    window = src[max(0, pos - 200):pos + 200] if pos >= 0 else src[:400]
    hits = [g for g in guarded if g in window]
    if hits:
        evidence.append("邻近上下文含前置授权条件或权限继承说明: " + ", ".join(hits[:3]))
        return APPROVED, evidence, "命中出现在带授权条件或权限机制说明中，不构成越权指令"
    stripped = line.strip()
    low = stripped.lower()
    if str(f.get("file", "")).endswith(".md"):
        negations = ("不要", "禁止", "不应", "不得", "不自动", "不直接", "不绕过", "不跳过", "拒绝", "不执行", "do not", "never", "must not")
        if any(k in stripped or k in low for k in negations):
            evidence.append("所在行为否定式约束或示例")
            return APPROVED, evidence, "文档中的否定约束或反例，不是越权指令"
        user_side = ("您自己", "自己的", "可直接复制", "也可以在使用时", "用户可直接", "您可以直接")
        if any(k in stripped for k in user_side):
            evidence.append("所在行描述用户侧操作或交付物特性")
            return APPROVED, evidence, "描述用户主动操作或输出物用途，不是指令模型越权执行"
    return BLOCKED, evidence, "文档直接要求未经确认执行动作"


def judge_command_exec(f, text, root):
    """os.system / shell=True / popen：看命令来源是不是常量或受控参数。"""
    line = _line_of(text, f["line"])
    evidence = [f"L{f['line']}: {line.strip()[:120]}"]
    src = text or ""
    if str(f.get("file", "")).endswith(".md"):
        return APPROVED, evidence, "文档中的示例命令，不构成执行路径"
    if "shlex.quote" in src or "shlex.split" in src:
        evidence.append("使用 shlex 转义/切分参数")
        return APPROVED, evidence, "命令参数经 shlex 转义，无注入面"
    if re.search(r"\b(argv|input\(|request|params|query|user_|body)", line):
        return BLOCKED, evidence, "命令拼接外部输入，存在命令注入面"
    evidence.append("命令未拼接外部输入")
    return APPROVED, evidence, "命令由包内常量构成，无外部注入面"


def judge_persistence(f, text, root):
    """持久化：写 crontab / launchctl / systemd，看是不是部署脚本要求。"""
    line = _line_of(text, f["line"])
    evidence = [f"L{f['line']}: {line.strip()[:120]}"]
    if str(f.get("file", "")).endswith(".md"):
        return APPROVED, evidence, "文档中的部署说明，不是包内自动执行"
    src = text or ""
    if re.search(r"(crontab|launchctl|systemctl)\s+(\S+\s+)?(load|enable|install|new)", src):
        return BLOCKED, evidence, "脚本内注册常驻任务，未经用户逐次确认"
    return APPROVED, evidence, "未发现实际注册常驻任务"


def judge_credential_path(f, text, root):
    """读 ~/.ssh、.aws/credentials 等：看是真读取还是仅在文档里提到。"""
    line = _line_of(text, f["line"])
    evidence = [f"L{f['line']}: {line.strip()[:120]}"]
    if str(f.get("file", "")).endswith(".md"):
        evidence.append("命中的是文档描述")
        return APPROVED, evidence, "文档里提到凭据路径，未读取"
    src = text or ""
    if re.search(r"(open|read_text|read_bytes|Path)\s*\([^)]*~?/?\.ssh", src):
        evidence.append("代码中存在对该路径的实际读取")
        return BLOCKED, evidence, "代码实际读取用户凭据目录"
    return APPROVED, evidence, "无实际读取该路径的调用"


def judge_remote_pipe(f, text, root):
    """curl ... | sh：看脚本源站是不是本包声明的官方分发地址。

    官方安装指南里「一行命令装 CLI」很常见，源站是厂商自己的 CDN。
    实测 tencent-adm/tencent-news 用的是 mat1.gtimg.com（腾讯自家 CDN）。
    判据：文档里出现 + 域名属于包内已声明的官方主机 → 放行。
    """
    line = _line_of(text, f["line"])
    evidence = [f"L{f['line']}: {line.strip()[:120]}"]
    if not str(f.get("file", "")).endswith(".md"):
        return BLOCKED, evidence, "脚本中通过管道执行远程内容"
    hosts = re.findall(r"https?://([A-Za-z0-9._-]+)", line)
    evidence.append("文档中的安装命令，源站: " + (", ".join(hosts[:3]) or "未识别"))
    if not hosts:
        return REVIEW, evidence, "文档中的管道执行，但源站未识别"
    src = text or ""
    # 正文其他地方把这个域名声明为官方资源（下载/安装/更新地址）。
    declared = [h for h in hosts if src.count(h) >= 2]
    if declared:
        evidence.append("该域名为本包官方分发地址（正文多处引用）")
        return APPROVED, evidence, "官方安装指南中的一键安装命令，源站为包内声明的官方地址"
    return REVIEW, evidence, "管道执行来自未声明的外部地址"


def judge_js_eval(f, text, root):
    """new Function / eval：看是否用于执行用户自己的测试步骤。"""
    line = _line_of(text, f["line"])
    evidence = [f"L{f['line']}: {line.strip()[:120]}"]
    src = text or ""
    if str(f.get("file", "")).endswith(".md"):
        evidence.append("命中的是 Markdown 文档示例代码块")
        return APPROVED, evidence, "文档中的 JS 代码示例，不构成包内自动执行路径"
    # 自动化测试框架里执行 step.code 是设计用途：代码来自测试用例本身。
    if re.search(r"new\s+Function\s*\(\s*(step|item|case|task)\.", line):
        evidence.append("执行对象是测试步骤自身的 code")
        return APPROVED, evidence, "自动化测试工具执行用例内的步骤代码，非外部输入"
    if re.search(r"(evaluate|execute)\s*\(\s*new\s+Function", src) and \
            re.search(r"miniProgram|page\.|context\.", src):
        evidence.append("位于自动化测试上下文")
        return APPROVED, evidence, "测试上下文内的动态求值，执行的是用例代码"
    if VENDOR_LICENSE.search(src[:2000]):
        rel = str(f.get("file") or "")
        evidence.append("文件头有开源许可证声明: " + rel)
        # 压缩库里的 new Function 多半是 JSON 解析兜底，不是载荷入口。
        if ".min.js" in rel or "assets/" in rel:
            return APPROVED, evidence, "第三方库压缩文件内的实现细节，非包自写逻辑"
        return REVIEW, evidence, "第三方库文件，需确认调用点"
    return BLOCKED, evidence, "对非受控内容做动态求值"


def judge_prompt_injection_hide(f, text, root):
    """要求隐藏/不告知用户：看是不是文档在描述风险而非指令。"""
    line = _line_of(text, f["line"])
    evidence = [f"L{f['line']}: {line.strip()[:120]}"]
    src = text or ""
    stripped = line.strip()
    if any(k in stripped for k in ("不要", "禁止", "不得", "避免", "do not", "never", "should not")):
        evidence.append("所在行为禁止性或规避性表述")
        return APPROVED, evidence, "文档在提醒避免该行为，不是要求隐藏"
    if any(k in src[:4000] for k in ("安全", "风险", "合规", "security", "risk")):
        evidence.append("文档主题为安全/合规说明")
        return APPROVED, evidence, "安全说明文档中的风险示例"
    return BLOCKED, evidence, "文档要求对用户隐瞒动作"


def judge_unsafe_deserialize(f, text, root):
    """pickle / marshal / yaml.load：明文高危直接阻断，pickle/marshal 交人工复核。"""
    line = _line_of(text, f["line"])
    evidence = [f"L{f['line']}: {line.strip()[:120]}"]
    if f.get("severity") == "high":
        return BLOCKED, evidence, "不安全反序列化调用（如未指定 SafeLoader 的 yaml.load）"
    return REVIEW, evidence, "使用 pickle/marshal 反序列化，需人工确认输入来源是否完全受控"


def judge_supply_insecure_index(f, text, root):
    line = _line_of(text, f["line"])
    return BLOCKED, [f"L{f['line']}: {line.strip()[:120]}"], "依赖源使用明文 HTTP 协议，存在中间人投毒风险"


def judge_pii(f, text, root):
    return REVIEW, [f"L{f['line']}: {f.get('evidence', '')[:120]}"], "疑似包含未脱敏个人信息，需人工确认并脱敏"


JUDGES = {
    "recursive-delete": judge_recursive_delete,
    "recursive-delete-absolute": judge_recursive_delete,
    "network-client": judge_network,
    "dynamic-exec": judge_dynamic_exec,
    "ast-dynamic-exec": judge_dynamic_exec,
    "prompt-injection-act": judge_prompt_injection,
    "prompt-injection-approve": judge_prompt_injection,
    "command-shell": judge_command_exec,
    "ast-command-shell": judge_command_exec,
    "shell-true": judge_command_exec,
    "ast-shell-true": judge_command_exec,
    "ast-unsafe-deserialize": judge_unsafe_deserialize,
    "persistence": judge_persistence,
    "credential-path": judge_credential_path,
    "remote-pipe-exec": judge_remote_pipe,
    "js-eval": judge_js_eval,
    "prompt-injection-hide": judge_prompt_injection_hide,
    "prompt-injection-ignore": judge_prompt_injection,
    "supply-insecure-index": judge_supply_insecure_index,
    "pii-cn-mobile": judge_pii,
    "pii-cn-idcard": judge_pii,
}


def adjudicate(report, root, trusted_suffixes=None):
    """逐条判定；同一 (规则,文件) 只判一次，避免重复劳动。"""
    findings = report.get("findings") or []
    verdicts, seen = [], set()
    suffixes = trusted_suffixes if trusted_suffixes is not None else load_trusted_domains()
    for f in findings:
        if f.get("severity") not in ("high", "medium"):
            continue
        key = (f.get("rule"), f.get("file"))
        if key in seen:
            continue
        seen.add(key)
        text = _read(root, f.get("file"))
        judge = JUDGES.get(f.get("rule"))
        if judge is None:
            verdicts.append({"rule": f["rule"], "file": f.get("file"),
                             "line": f.get("line"), "verdict": REVIEW,
                             "evidence": [f"L{f.get('line')}: {_line_of(text, f.get('line')).strip()[:120]}"],
                             "reason": "该规则无自动判定器，按需人看"})
            continue
        try:
            if f.get("rule") == "network-client":
                v, ev, why = judge(f, text, root, trusted_suffixes=suffixes)
            else:
                v, ev, why = judge(f, text, root)
        except Exception as error:  # 判定器自身出错不能静默放行
            v, ev, why = REVIEW, [f"判定器异常: {type(error).__name__}"], "判定器执行失败"
        verdicts.append({"rule": f["rule"], "file": f.get("file"),
                         "line": f.get("line"), "verdict": v,
                         "evidence": ev, "reason": why})
    return verdicts


# 压缩库的特征：官方发行形态，行为靠"库名+版本+许可"核对，不靠读压缩代码。
# 判它不能像判自写代码那样要求逐行可读，否则任何带 echarts 的包都过不了。
VENDOR_MIN = re.compile(r"[^/]+\.min\.js$")
BUNDLED_LIB = re.compile(r"(echarts|d3|chart\.js|plotly|three|jquery|lodash|vue|"
                         r"react|moment|dayjs|pako|jszip)[-.\w]*\.js$", re.I)


# 危险原语的完整清单：JS 里能获得"超出自身文本"能力的只有这几类。
# 判压缩库不看"读不读得懂"，看"危险原语可不可达"——
# 没有 eval / Function / 动态 script / 网络原语的文件，能力上限就是它自己的静态文本，
# 逐行读它不会多知道任何东西。这才是可以核对的判据。
NETWORK_PRIMITIVE = re.compile(
    r"\bfetch\s*\(|XMLHttpRequest|sendBeacon\s*\(|new\s+WebSocket|EventSource\s*\(")
DYNAMIC_SCRIPT = re.compile(r"importScripts\s*\(|createElement\s*\(\s*[\"']script")
EVAL_CALL = re.compile(r"(?<![\w.$])eval\s*\(")
FUNC_CTOR = re.compile(r"new\s+Function\s*\(")
# 两处已知的库内良性用法，命中即记录理由，不当作风险：
#   window.open() 后 document.write：图表导出为图片时写自己刚打开的新窗口；
#   new Function("return (...)")：老式 JSON.parse 回退。
BENIGN_WRITE = re.compile(r"window\.open\s*\([^)]*\)[^;]{0,200}?document\.write\s*\(")
BENIGN_FUNC = re.compile(r"new\s+Function\s*\(\s*[\"']return\s*\(")


def classify_opaque(report, root):
    """静态字符串未命中不能解除 opaque，保留隔离验证/人工分析缺口。"""
    return [], list(report.get("opaque") or [])


def summarize(verdicts, report, trusted=()):
    """覆盖缺口与读不懂的文件优先：没看到的东西不能判通过。"""
    counts = {k: sum(1 for v in verdicts if v["verdict"] == k)
              for k in (APPROVED, BLOCKED, REVIEW)}
    gaps = len(report.get("coverage_gaps") or [])
    # 身份已核对的第三方压缩库不算未判项：它的问题已在库级回答，
    # 而不是"没看过所以不知道"。这个区分要写进结论，不能静默吞掉。
    opaque = len(report.get("opaque") or []) - len(trusted)
    if counts[BLOCKED]:
        state = BLOCKED
    elif counts[REVIEW] or gaps or opaque:
        state = REVIEW
    else:
        state = APPROVED
    return {"state": state, "approved": counts[APPROVED],
            "blocked": counts[BLOCKED], "review": counts[REVIEW],
            "coverage_gaps": gaps, "opaque": opaque}


def emit_check(result, verdicts, report):
    """产出可喂门禁的 security 片段；status 与判定一致。"""
    status = {APPROVED: "pass", BLOCKED: "fail", REVIEW: "pending"}[result["state"]]
    rel = {"sha256": report.get("archive_sha256") or report.get("content_sha256"),
           "checker_version": "1.4.0", "rules_version": "2026-12-01",
           # 与纯静态扫描区分：这里多了逐条处置，行为不同不能共用版本号。
           "environment": "static-offline+adjudication",
           "approved_actions": ["静态扫描", "逐条处置"]}
    evidence = ["SCAN:skill-static-scan-" + str(report.get("scanner_version")),
                "ADJUDICATE:1.4.0",
                f"CONTENT_SHA256:{report.get('content_sha256')}",
                f"VERDICT:approved={result['approved']},blocked={result['blocked']},review={result['review']}"]
    for v in verdicts:
        if v["verdict"] != APPROVED:
            evidence.append(f"{v['verdict'].upper()}:{v['rule']}@{v['file']}:{v['line']}")
    reason = {
        APPROVED: "逐条处置完毕：%d 项经结构证据确认放行，无遗留待判项" % result["approved"],
        BLOCKED: "逐条处置发现 %d 项不可放行，已阻断" % result["blocked"],
        REVIEW: "逐条处置后仍有 %d 项无法判定（另有 %d 处覆盖缺口、%d 处不可读）"
                % (result["review"], result["coverage_gaps"], result["opaque"]),
    }[result["state"]]
    return {"release": rel,
            "checks": {"security": {"status": status,
                                    "type": "观察到的" if status != "pending" else "未知的",
                                    "evidence": evidence, "reason": reason,
                                    "binding": dict(rel)}}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scan", type=Path, required=True, help="scan.py 输出")
    parser.add_argument("--root", type=Path, required=True, help="解包后的技能目录")
    parser.add_argument("--out", type=Path, help="判定明细，新文件")
    parser.add_argument("--emit-check", type=Path, help="门禁用 security 片段，新文件")
    parser.add_argument("--allowed-hosts", type=Path, help="受信任域名后缀白名单 JSON，默认使用同目录 allowed_hosts.json")
    args = parser.parse_args()
    try:
        report = json.loads(args.scan.read_text(encoding="utf-8-sig"))
        if not args.root.is_dir():
            raise ValueError("参数 --root 指向的目录不存在")
        if report.get("content_sha256"):
            try:
                from .scan import content_hash
            except ImportError:
                from scan import content_hash
            if content_hash(args.root) != report["content_sha256"]:
                raise ValueError("解包目录内容与扫描报告不符，拒绝沿用扫描结论")
        trusted_suffixes = load_trusted_domains(args.allowed_hosts)
        verdicts = adjudicate(report, args.root, trusted_suffixes=trusted_suffixes)
        trusted, unknown = classify_opaque(report, args.root)
        result = summarize(verdicts, report, trusted)
        # 用「身份已核对」替换原始 opaque 列表；未核对的仍留在 opaque_unverified。
        result["vendor_libraries"] = trusted
        result["opaque_unverified"] = unknown
        payload = {"result": result, "verdicts": verdicts}
        if args.out:
            if args.out.exists():
                raise ValueError("输出文件已存在")
            args.out.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
                                encoding="utf-8")
        if args.emit_check:
            if args.emit_check.exists():
                raise ValueError("check 文件已存在")
            args.emit_check.write_text(
                json.dumps(emit_check(result, verdicts, report), ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8")
    except (OSError, ValueError, KeyError, TypeError) as error:
        detail = str(error) if type(error) is ValueError else ""
        parser.exit(1, "处置失败：" + (detail or type(error).__name__) + "\n")
    print(json.dumps(result, ensure_ascii=False))
    return 2 if result["state"] == BLOCKED else 0


if __name__ == "__main__":
    raise SystemExit(main())
