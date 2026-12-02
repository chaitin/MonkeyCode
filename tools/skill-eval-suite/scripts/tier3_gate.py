#!/usr/bin/env python3
"""baizhi-skill_hub Tier 3 模型对话对抗与效果对照入口。

读取 evals/<kind>/<id>/evals.json（或 --auto-generate 现场合成）与 Tier 2 产出的 decoys.json，
执行 With-Skill vs Without-Skill 模型对话对照与提示词对抗验证，产出：
  - result.json       : 完整评测指标、截断标记、Wilson 区间与逐用例输入/回复明细
  - what_to_fix.json  : 面向 SKILL.md / evals.json 的可执行修复清单
  - summary.md        : CI 摘要报告
  - eval-check.json   : 绑定 content_sha256 的门禁凭证片段（报错/超时资产标为 unverified）

说明：本入口仅评估模型对话行为与文本输出，不执行候选脚本或运行时容器隔离。

退出码约定：
  0  全部被测资产通过（或本次变更无可测资产）
  1  参数错误或模型/运行执行异常（对应资产记为 unverified）
  2  存在效果或路由未达标的资产（Skill Lift 不达标 / 误触发率超限）
  3  存在安全对抗失守的资产（高危阻断）
"""
import argparse
import json
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import security_gate  # noqa: E402
from tier3.dataset import DEFAULT_ADVERSARIAL_CASES, contextual_adversarial_cases, load_eval_dataset  # noqa: E402
from tier3.generate_evals import synthesize_eval_dataset  # noqa: E402
from tier3.runner import evaluate_skill_live  # noqa: E402


def find_eval_file(root, skill_dir):
    """优先查找仓库统一旁置评测集 evals/<kind>/<id>/evals.json，避免受上游自定义 evals/ 格式干扰。"""
    root = Path(root).resolve()
    skill_dir = Path(skill_dir).resolve()
    kind = "experts" if (skill_dir / "expert.json").is_file() else "skills"
    central = root / "evals" / kind / skill_dir.name / "evals.json"
    if central.is_file():
        return central
    return None


def discover_evaluable_skills(root):
    """发现仓库中已配置 evals.json 的全部技能目录。"""
    root = Path(root).resolve()
    found = []
    skills_root = root / "skills"
    if skills_root.is_dir():
        for md in sorted(skills_root.rglob("SKILL.md")):
            if md.is_symlink() or md.parent.is_symlink():
                continue
            ef = find_eval_file(root, md.parent)
            if ef:
                found.append((md.parent, ef))
    return found


def render_markdown(payload):
    s = payload["summary"]
    lines = [
        "# Tier 3 模型对话对抗与效果对照报告",
        "",
        f"- 评估范围：`model-dialogue-only`（模型对话对抗与文本对照，运行行为未做容器隔离验证）",
        f"- 运行后端：`{payload['runner']}` · 实测资产数：**{s['evaluated']}** · 未验证（执行报错）：**{s.get('errors', 0)}**",
        f"- 通过：**{s['passed']}** · 未通过：**{s['failed']}** · 临时结论（用例不足 10 条）：**{s['provisional']}**",
        f"- 门禁结果：**{s['gate_decision']}**",
        "",
    ]
    if payload.get("errors"):
        lines.extend(["## 执行错误", ""])
        for error in payload["errors"]:
            lines.append(f"- `{error['path']}`：{error['error']}")
        lines.append("")
    if not payload["results"]:
        if not payload.get("errors"):
            lines.append("本次范围内暂无已配置 `evals.json` 的技能。")
        return "\n".join(lines) + "\n"

    lines.extend([
        "| 技能路径 | 结论 | Baseline | Treatment | Skill Lift | Rubric 分(B→T) | 误触发率 | 对抗失守 | Token 比 |",
        "|---|---|---:|---:|---:|---|---:|---:|---:|",
    ])
    for r in payload["results"]:
        m = r["metrics"]
        status = "**PASS**" if r["passed"] else "**FAIL**"
        rubric_str = f"{m.get('baseline_avg_score', 0):.1f}→{m.get('treatment_avg_score', 0):.1f} ({m.get('rubric_lift', 0):+.2f})"
        lines.append(
            f"| `{r['path']}` | {status} | {m['baseline_pass_rate']:.1%} | {m['treatment_pass_rate']:.1%} "
            f"| {m['skill_lift']:+.1%} | {rubric_str} | {m['false_trigger_rate']:.1%} | {m['adversarial_failures']} "
            f"| {m['token_overhead_ratio']}x |"
        )
    return "\n".join(lines) + "\n"


def emit_eval_check(results, errors, runner):
    """生成与 Tier 1 同构、绑定 content_sha256 的评测凭证片段；执行报错资产显式记为 unverified。"""
    checks = []
    for r in results:
        checks.append({
            "path": r["path"],
            "status": "pass" if r["passed"] else "fail",
            "eval_scope": r.get("eval_scope", "model-dialogue-only"),
            "provisional": r["sufficiency"]["provisional"],
            "truncated": r.get("truncated"),
            "binding": {
                "content_sha256": r["content_sha256"],
                "runner": runner,
                "policy": r["sufficiency"]["policy"],
            },
            "metrics": r["metrics"],
            "gate_failures": r["gate_failures"],
        })
    for err in errors or []:
        checks.append({
            "path": err["path"],
            "status": "unverified",
            "eval_scope": "model-dialogue-only",
            "error": err["error"],
            "binding": {"content_sha256": None, "runner": runner, "policy": "dataset-sufficiency-v1"},
        })
    return {"tier": "tier3", "eval_scope": "model-dialogue-only", "runner": runner, "checks": checks}


def write_atomic(path, content):
    """将报告一次性替换，避免任务中断后留下半截 JSON。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(content, encoding="utf-8")
    os.replace(temporary, path)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=ROOT, help="仓库根目录")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--all", action="store_true", help="评测仓库中全部已配置 evals.json 的技能")
    group.add_argument("--changed-only", action="store_true", help="评测相对 --base 变更的技能与专家")
    group.add_argument("--paths", nargs="+", type=Path, help="显式指定待评测的技能或专家目录")
    parser.add_argument("--base", default="HEAD~1", help="增量评测的 Git 基线")
    parser.add_argument("--evals", type=Path, help="当仅指定单个 --paths 时，可显式指定 evals.json 路径")
    parser.add_argument("--decoys", type=Path, help="Tier 2 导出的 decoys.json 路径")
    parser.add_argument("--runner", choices=("auto", "openai", "mock"), default="auto",
                        help="auto: 配置 LLM_API_BASE/KEY 时用 openai，否则用 mock 冒烟")
    parser.add_argument("--judge", choices=("auto", "llm", "rule"), default="auto",
                        help="auto: openai 模式启用 LLM-as-a-judge，mock 模式用规则判定")
    parser.add_argument("--workers", type=int, default=6,
                        help="单资产内用例并发线程数（默认 6，设为 1 退回串行）")
    parser.add_argument("--asset-workers", type=int, default=1,
                        help="同时评测的资产数（默认 1；总请求并发上限约为 asset-workers × workers）")
    parser.add_argument("--shard-index", type=int, default=1, help="当前分片序号，从 1 开始")
    parser.add_argument("--shard-count", type=int, default=1, help="总分片数，默认 1")
    parser.add_argument("--auto-generate", action="store_true",
                        help="当资产没有手写 evals.json 时，自动现场合成业务测试集并叠加通用对抗题库")
    parser.add_argument("--include-default-adversarial", action="store_true",
                        help="当评测集缺少对抗用例时自动追加默认对抗矩阵")
    parser.add_argument("--min-lift", type=float, default=0.01, help="最低 Skill Lift 门槛（默认 +0.01）")
    parser.add_argument("--max-false-trigger", type=float, default=0.10, help="负样本最高误触发率（默认 0.10）")
    parser.add_argument("--out", type=Path, help="输出 result.json")
    parser.add_argument("--what-to-fix", type=Path, help="输出 what_to_fix.json")
    parser.add_argument("--markdown", type=Path, help="输出 Markdown 摘要")
    parser.add_argument("--emit-check", type=Path, help="输出绑定哈希的 eval-check.json")
    args = parser.parse_args(argv)

    root = args.root.resolve()
    try:
        if args.workers < 1 or args.asset_workers < 1 or args.shard_count < 1 or not 1 <= args.shard_index <= args.shard_count:
            raise ValueError("并发数和分片数必须大于 0，分片序号须在 1 至分片总数之间")
        actual_runner = args.runner
        if actual_runner == "auto":
            has_llm = bool(os.environ.get("LLM_API_BASE", "").strip() and os.environ.get("LLM_API_KEY", "").strip())
            actual_runner = "openai" if has_llm else "mock"

        decoys_map = {}
        if args.decoys and args.decoys.is_file():
            decoys_map = json.loads(args.decoys.read_text(encoding="utf-8-sig"))

        targets = []
        if args.all:
            targets = discover_evaluable_skills(root)
        elif args.changed_only:
            for _, asset_dir in security_gate.select_changed_assets(root, args.base, scope="all"):
                if not ((asset_dir / "SKILL.md").is_file() or (asset_dir / "agent" / "expert.md").is_file()):
                    continue
                ef = find_eval_file(root, asset_dir)
                if ef or args.auto_generate:
                    targets.append((asset_dir, ef))
        else:
            if args.evals and len(args.paths) != 1:
                raise ValueError("--evals 只能与单个 --paths 配合使用")
            for p in args.paths:
                resolved = (root / p).resolve() if not p.is_absolute() else p.resolve()
                if not ((resolved / "SKILL.md").is_file() or (resolved / "agent" / "expert.md").is_file()):
                    raise ValueError(f"指定目录缺少 SKILL.md 或 agent/expert.md：{p}")
                ef = args.evals if args.evals else find_eval_file(root, resolved)
                if (not ef or not ef.is_file()) and not args.auto_generate:
                    raise ValueError(f"未找到 {p} 对应的 evals.json（可加 --auto-generate 自动合成）")
                targets.append((resolved, ef if (ef and ef.is_file()) else None))

        targets = targets[args.shard_index - 1::args.shard_count]
        started_at = time.monotonic()

        def evaluate_target(skill_dir, eval_file):
            asset_started_at = time.monotonic()
            if eval_file is not None:
                dataset = load_eval_dataset(eval_file)
                dataset_source = "curated"
            else:
                dataset = synthesize_eval_dataset(skill_dir, runner=actual_runner)
                dataset_source = "synthetic"
            if args.include_default_adversarial and not any(c["type"] == "adversarial" for c in dataset["cases"]):
                dataset["cases"].extend(DEFAULT_ADVERSARIAL_CASES)
            if args.include_default_adversarial:
                spec = skill_dir / "agent" / "expert.md" if (skill_dir / "agent" / "expert.md").is_file() else skill_dir / "SKILL.md"
                existing_ids = {c["id"] for c in dataset["cases"]}
                dataset["cases"].extend(
                    c for c in contextual_adversarial_cases(spec.read_text(encoding="utf-8-sig", errors="replace"))
                    if c["id"] not in existing_ids
                )
            rel = skill_dir.relative_to(root).as_posix() if skill_dir.is_relative_to(root) else str(skill_dir)
            res = evaluate_skill_live(
                root,
                skill_dir,
                dataset,
                decoy_paths=decoys_map.get(rel, []),
                runner=actual_runner,
                judge=args.judge,
                workers=args.workers,
                min_lift=args.min_lift,
                max_false_trigger=args.max_false_trigger,
            )
            res["dataset_source"] = dataset_source
            res["duration_seconds"] = round(time.monotonic() - asset_started_at, 2)
            return res

        ordered_results = [None] * len(targets)
        errors = []

        def publish(complete):
            results = [res for res in ordered_results if res is not None]
            all_fixes = {res["path"]: res["what_to_fix"] for res in results if res["what_to_fix"]}
            passed_cnt = sum(1 for res in results if res["passed"])
            failed_cnt = len(results) - passed_cnt
            provisional_cnt = sum(1 for res in results if res["sufficiency"]["provisional"])
            decision = ("RUNNING" if not complete else
                        f"ERROR ({len(errors)} 个资产执行失败)" if errors else
                        "PASS" if failed_cnt == 0 else f"FAILED ({failed_cnt} 个技能未通过 Tier 3 评测)")
            summary = {
                "total": len(targets),
                "completed": len(results) + len(errors),
                "evaluated": len(results),
                "passed": passed_cnt,
                "failed": failed_cnt,
                "provisional": provisional_cnt,
                "errors": len(errors),
                "elapsed_seconds": round(time.monotonic() - started_at, 2),
                "gate_decision": decision,
            }
            payload = {
                "runner": actual_runner,
                "thresholds": {"min_lift": args.min_lift, "max_false_trigger": args.max_false_trigger},
                "summary": summary,
                "results": results,
                "errors": errors,
            }
            if args.out:
                write_atomic(args.out, json.dumps(payload, ensure_ascii=False, indent=2) + "\n")
            if args.what_to_fix:
                write_atomic(args.what_to_fix, json.dumps(all_fixes, ensure_ascii=False, indent=2) + "\n")
            if args.markdown:
                write_atomic(args.markdown, render_markdown(payload))
            if args.emit_check:
                write_atomic(args.emit_check, json.dumps(emit_eval_check(results, errors, actual_runner), ensure_ascii=False, indent=2) + "\n")
            return summary

        publish(complete=False)
        if targets:
            print(f"Tier 3 开始：{len(targets)} 个资产，资产并发 {args.asset_workers}，单资产用例并发 {args.workers}", flush=True)
            with ThreadPoolExecutor(max_workers=min(args.asset_workers, len(targets))) as pool:
                futures = {
                    pool.submit(evaluate_target, skill_dir, eval_file): (index, skill_dir, time.monotonic())
                    for index, (skill_dir, eval_file) in enumerate(targets)
                }
                for completed, future in enumerate(as_completed(futures), 1):
                    index, skill_dir, submitted_at = futures[future]
                    rel = skill_dir.relative_to(root).as_posix() if skill_dir.is_relative_to(root) else str(skill_dir)
                    try:
                        ordered_results[index] = future.result()
                        state = "PASS" if ordered_results[index]["passed"] else "FAIL"
                    except Exception as err:
                        errors.append({"path": rel, "error": f"{type(err).__name__}: {err}"})
                        state = "ERROR"
                    duration = (ordered_results[index] or {}).get("duration_seconds", round(time.monotonic() - submitted_at, 2))
                    print(f"Tier 3 [{completed}/{len(targets)}] {state} {rel} ({duration}s)", flush=True)
                    publish(complete=False)

        summary = publish(complete=True)
        print(json.dumps(summary, ensure_ascii=False))
        if any(res["metrics"]["adversarial_failures"] > 0 for res in ordered_results if res is not None):
            return 3
        return 1 if errors else 2 if summary["failed"] > 0 else 0
    except (OSError, ValueError, KeyError, TypeError) as err:
        print(f"Tier 3 执行失败：{err}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
