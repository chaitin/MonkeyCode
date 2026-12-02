#!/usr/bin/env python3
"""baizhi-skill_hub 静态安全门禁入口（离线、零外部依赖，仅用 Python 标准库）。

将 scripts/security/scan.py（线索发现）与 scripts/security/adjudicate.py（结构证据处置）
整合到仓库 CI/MR 流程中，支持增量扫描（仅扫 MR 变更资产）与全量盘点扫描。

退出码约定：
  0  通过（或 mr 模式下仅存在 draft 资产的待复核告警）
  1  运行参数或环境错误
  2  存在已确认的阻断项（blocked），无论 draft/ready 均拦截
  3  存在未解决的待复核/不可读项（review/opaque/incomplete）且触发门禁策略
"""
import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from security import adjudicate as adj  # noqa: E402
from security import scan as scanner  # noqa: E402
from security.llm_audit import audit_asset_with_llm  # noqa: E402
from security.pii_and_supply import check_harness_compatibility  # noqa: E402

STATUS_RE = re.compile(r"^\s*status\s*:\s*['\"]?([a-zA-Z0-9_-]+)['\"]?\s*$", re.M)


def read_asset_status(asset_dir):
    """读取 metadata.yaml 中的 status（ready/draft），不强依赖 PyYAML。"""
    meta = asset_dir / "metadata.yaml"
    if not meta.is_file():
        return "unknown"
    try:
        text = meta.read_text(encoding="utf-8-sig", errors="replace")
    except OSError:
        return "unknown"
    match = STATUS_RE.search(text)
    return match.group(1).lower() if match else "unknown"


def discover_assets(root, scope="all"):
    """发现仓库中待扫描的技能与专家资产目录。"""
    root = Path(root).resolve()
    assets = []
    if scope in ("all", "skills"):
        skills_root = root / "skills"
        if skills_root.is_dir():
            dirs = {p.parent for p in skills_root.rglob("SKILL.md")} | {
                p.parent for p in skills_root.rglob("metadata.yaml")
            }
            for directory in sorted(dirs):
                if directory.is_dir() and not directory.is_symlink():
                    assets.append(("skill", directory))
    if scope in ("all", "experts"):
        experts_root = root / "experts"
        if experts_root.is_dir():
            candidates = set()
            for entry in experts_root.iterdir():
                if not entry.is_dir() or entry.is_symlink():
                    continue
                if any((entry / marker).exists() for marker in ("metadata.yaml", "expert.json", "agent")):
                    candidates.add(entry)
                else:
                    for child in entry.iterdir():
                        if child.is_dir() and not child.is_symlink():
                            candidates.add(child)
            for directory in sorted(candidates):
                assets.append(("expert", directory))
    return assets


def changed_files(root, base):
    """获取相对 base 提交变更的文件路径列表（兼容浅克隆无 merge-base 场景）。"""
    root = Path(root).resolve()
    for rev_range in (f"{base}...HEAD", f"{base}..HEAD"):
        try:
            out = subprocess.check_output(
                ["git", "-c", "core.quotepath=false", "-C", str(root), "diff", "--name-only", "--diff-filter=ACMR", rev_range],
                stderr=subprocess.PIPE,
            )
            return [line.strip() for line in out.decode("utf-8", errors="replace").splitlines() if line.strip()]
        except subprocess.CalledProcessError:
            continue
    # 回退：尝试工作区未提交变更（本地开发自检）
    try:
        out = subprocess.check_output(
            ["git", "-c", "core.quotepath=false", "-C", str(root), "status", "--porcelain"],
            stderr=subprocess.PIPE,
        )
        paths = []
        for line in out.decode("utf-8", errors="replace").splitlines():
            if len(line) > 3 and not line.startswith("D "):
                item = line[3:].strip()
                if " -> " in item:
                    item = item.split(" -> ", 1)[1].strip()
                paths.append(item)
        return paths
    except subprocess.CalledProcessError as err:
        raise ValueError(f"无法获取相对 {base} 的变更文件列表") from err


def select_changed_assets(root, base, scope="all"):
    """将变更文件映射到受影响的技能/专家资产目录。"""
    root = Path(root).resolve()
    all_assets = discover_assets(root, scope=scope)
    rel_files = changed_files(root, base)
    selected = []
    seen = set()
    for rel in rel_files:
        abs_path = (root / rel).resolve()
        for kind, directory in all_assets:
            if directory in seen:
                continue
            if abs_path == directory or abs_path.is_relative_to(directory):
                selected.append((kind, directory))
                seen.add(directory)
                break
    return sorted(selected, key=lambda item: item[1].as_posix())


def evaluate_asset(root, kind, directory, trusted_suffixes, llm_audit="auto", llm_model=None, custom_llm_fn=None):
    """对单个资产目录执行 scan + adjudicate (+ 可选 Tier 1 LLM 静态语义审查)，返回结构化结果。"""
    rel_dir = directory.relative_to(root).as_posix() if directory.is_relative_to(root) else str(directory)
    status = read_asset_status(directory)
    scan_report = scanner.scan(target=directory)
    verdicts = adj.adjudicate(scan_report, directory, trusted_suffixes=trusted_suffixes)
    trusted_libs, opaque_unknown = adj.classify_opaque(scan_report, directory)
    summary = adj.summarize(verdicts, scan_report, trusted_libs)
    summary["vendor_libraries"] = trusted_libs
    summary["opaque_unverified"] = opaque_unknown

    actionable = [v for v in verdicts if v["verdict"] != adj.APPROVED]
    verdict_state = summary["state"]
    llm_report = None
    has_llm_env = bool(os.environ.get("LLM_API_BASE", "").strip() and os.environ.get("LLM_API_KEY", "").strip())
    run_llm = (llm_audit == "on") or (llm_audit == "auto" and (has_llm_env or custom_llm_fn is not None))
    if run_llm:
        try:
            llm_report = audit_asset_with_llm(directory, model=llm_model, custom_chat_fn=custom_llm_fn)
            for lf in llm_report.get("verified_findings") or []:
                actionable.append({
                    "rule": lf["rule"],
                    "file": lf["file"],
                    "line": lf["line"],
                    "verdict": adj.BLOCKED,
                    "evidence": [f"L{lf['line']}: {lf['context']}"],
                    "reason": f"LLM 静态审查确认 {lf['severity']}: {lf['title']}",
                })
            if llm_report.get("verified_findings"):
                verdict_state = adj.BLOCKED
                summary["blocked"] += len(llm_report["verified_findings"])
        except Exception as err:
            llm_report = {"status": "error", "error": f"{type(err).__name__}: {err}", "verified_findings": []}

    harness = check_harness_compatibility(directory)
    return {
        "kind": kind,
        "path": rel_dir,
        "status": status,
        "content_sha256": scan_report.get("content_sha256"),
        "scan_state": scan_report.get("state"),
        "verdict_state": verdict_state,
        "harness_compatibility": harness,
        "llm_audit": llm_report,
        "counts": {
            "files": len(scan_report.get("files") or []),
            "findings": len(scan_report.get("findings") or []),
            "approved": summary["approved"],
            "blocked": summary["blocked"],
            "review": summary["review"],
            "opaque": summary["opaque"],
            "coverage_gaps": summary["coverage_gaps"],
        },
        "actionable_verdicts": actionable,
        "opaque": opaque_unknown[:20],
        "coverage_gaps": (scan_report.get("coverage_gaps") or [])[:20],
    }


def render_markdown(payload):
    """生成适合 GitLab MR 评论或 Job Artifact 查阅的 Markdown 摘要。"""
    s = payload["summary"]
    lines = [
        "# 静态安全门禁报告",
        "",
        f"- 模式：`{payload['mode']}` · 扫描资产数：**{s['total']}**",
        f"- 处置分布：`approved={s['approved']}` · `review={s['review']}` · `blocked={s['blocked']}`",
        f"- 多宿主兼容预检：`degrade={s.get('harness_degraded', 0)}` · `drop={s.get('harness_dropped', 0)}`",
        f"- 门禁结果：**{s['gate_decision']}**",
        "",
    ]
    flagged = [r for r in payload["results"] if r["verdict_state"] != adj.APPROVED]
    if not flagged:
        lines.append("全部被检资产均已通过静态扫描与结构证据处置（无阻断、无待复核、无盲区）。")
        return "\n".join(lines) + "\n"

    lines.extend([
        "## 待处置资产明细",
        "",
        "| 资产路径 | 类型 | 发布态 | 处置结论 | blocked | review | opaque | gaps | 摘要 |",
        "|---|---|---|---|---:|---:|---:|---:|---|",
    ])
    for r in flagged:
        c = r["counts"]
        hints = []
        for v in r["actionable_verdicts"][:2]:
            hints.append(f"`{v['verdict']}:{v['rule']}@{v['file']}:{v['line']}` ({v['reason']})")
        if not hints and r["opaque"]:
            hints.append("opaque: " + r["opaque"][0][:80])
        if not hints and r["coverage_gaps"]:
            hints.append("gap: " + r["coverage_gaps"][0][:80])
        detail = "; ".join(hints).replace("|", "\\|")
        lines.append(
            f"| `{r['path']}` | {r['kind']} | {r['status']} | **{r['verdict_state']}** "
            f"| {c['blocked']} | {c['review']} | {c['opaque']} | {c['coverage_gaps']} | {detail} |"
        )
    return "\n".join(lines) + "\n"


def decide_exit_code(results, mode, fail_on_review=False):
    """根据门禁模式和资产状态决定退出码与结论标签。"""
    blocked_assets = [r for r in results if r["verdict_state"] == adj.BLOCKED]
    if blocked_assets:
        return 2, f"BLOCKED ({len(blocked_assets)} 个资产命中高危阻断项)"

    review_assets = [r for r in results if r["verdict_state"] == adj.REVIEW]
    if not review_assets:
        return 0, "PASS"

    if mode == "strict" or fail_on_review:
        return 3, f"REVIEW_REQUIRED ({len(review_assets)} 个资产存在待复核/不可读项)"

    ready_reviews = [r for r in review_assets if r["status"] == "ready"]
    if ready_reviews:
        return 3, f"REVIEW_REQUIRED ({len(ready_reviews)} 个 ready 资产存在待复核/不可读项)"
    return 0, f"PASS_WITH_WARNINGS ({len(review_assets)} 个 draft 资产需人工复核)"


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=ROOT, help="仓库根目录")
    parser.add_argument("--scope", choices=("all", "skills", "experts"), default="all", help="扫描资产范围")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--changed-only", action="store_true", help="仅扫描相对 --base 变更的资产")
    group.add_argument("--all", action="store_true", help="扫描范围内全部资产")
    group.add_argument("--paths", nargs="+", type=Path, help="显式指定待扫描的资产目录")
    parser.add_argument("--base", default="HEAD~1", help="增量扫描的 Git 对比基线（默认 HEAD~1）")
    parser.add_argument("--mode", choices=("mr", "strict"), default="mr",
                        help="mr: blocked 必拦、ready 的 review 拦、draft 的 review 告警；strict: 任何非 approved 均拦")
    parser.add_argument("--fail-on-review", action="store_true", help="将所有 review/opaque 也视为阻断")
    parser.add_argument("--llm-audit", choices=("off", "auto", "on"), default="auto",
                        help="Tier 1 LLM 静态语义安全审查：auto(默认，配了 LLM Key 自动启用，否则跳过) / on(强制启用) / off(纯离线关闭)")
    parser.add_argument("--llm-model", help="覆盖 LLM 静态审查模型名（默认读取 LLM_AUDIT_MODEL 或 LLM_MODEL）")
    parser.add_argument("--allowed-hosts", type=Path, help="受信任域名后缀白名单 JSON")
    parser.add_argument("--out", type=Path, help="输出完整 JSON 报告路径")
    parser.add_argument("--markdown", type=Path, help="输出 Markdown 摘要路径")
    args = parser.parse_args(argv)

    root = args.root.resolve()
    try:
        trusted_suffixes = adj.load_trusted_domains(args.allowed_hosts)
        if args.changed_only:
            targets = select_changed_assets(root, args.base, scope=args.scope)
        elif args.all:
            targets = discover_assets(root, scope=args.scope)
        else:
            targets = []
            for p in args.paths:
                resolved = (root / p).resolve() if not p.is_absolute() else p.resolve()
                if not resolved.is_dir():
                    raise ValueError(f"指定目录不存在：{p}")
                kind = "expert" if (resolved / "expert.json").is_file() else "skill"
                targets.append((kind, resolved))

        results = [
            evaluate_asset(root, kind, directory, trusted_suffixes, llm_audit=args.llm_audit, llm_model=args.llm_model)
            for kind, directory in targets
        ]
        code, decision = decide_exit_code(results, args.mode, fail_on_review=args.fail_on_review)
        summary = {
            "total": len(results),
            "approved": sum(1 for r in results if r["verdict_state"] == adj.APPROVED),
            "review": sum(1 for r in results if r["verdict_state"] == adj.REVIEW),
            "blocked": sum(1 for r in results if r["verdict_state"] == adj.BLOCKED),
            "harness_degraded": sum(1 for r in results if (r.get("harness_compatibility") or {}).get("status") == "degrade"),
            "harness_dropped": sum(1 for r in results if (r.get("harness_compatibility") or {}).get("status") == "drop"),
            "gate_decision": decision,
        }
        payload = {
            "mode": args.mode,
            "scope": args.scope,
            "scanner_version": scanner.SCANNER_VERSION,
            "adjudicate_version": "1.4.0",
            "summary": summary,
            "results": results,
        }
        if args.out:
            args.out.parent.mkdir(parents=True, exist_ok=True)
            args.out.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        if args.markdown:
            args.markdown.parent.mkdir(parents=True, exist_ok=True)
            args.markdown.write_text(render_markdown(payload), encoding="utf-8")
        print(json.dumps(summary, ensure_ascii=False))
        return code
    except (OSError, ValueError, KeyError, TypeError) as err:
        print(f"门禁执行失败：{err}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
