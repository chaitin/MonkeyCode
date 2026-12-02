#!/usr/bin/env python3
"""baizhi-skill_hub Tier 2 门禁入口：语义查重 + 文档质量四维打分 + Tier 3 Decoys 生成。

支持全库（275 独立技能 + 380 专家内置技能）与 MR 增量扫描。
默认采用纯标准库离线 TF-IDF 后端；当配置 EMBEDDING_API_BASE / EMBEDDING_API_KEY 时自动切换向量接口。

退出码约定：
  0  通过（或仅存在非阻断建议）
  1  运行参数或环境错误
  2  触发阻断条件（--fail-on-dup 命中高度重复，或 --fail-on-quality 低于最低质量分）
"""
import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import security_gate  # noqa: E402
from tier2.quality import score_expert, score_skill  # noqa: E402
from tier2.similarity import compute_catalog_similarity  # noqa: E402


def discover_all_units(root, scope="all"):
    """发现仓库中待评估单元：独立技能（skills/）按单个技能，专家（experts/）按专家整体。"""
    root = Path(root).resolve()
    items = []
    if scope in ("all", "skills"):
        skills_root = root / "skills"
        if skills_root.is_dir():
            for md in sorted(skills_root.rglob("SKILL.md")):
                if md.is_symlink() or md.parent.is_symlink():
                    continue
                rel = md.parent.relative_to(root).as_posix()
                items.append({"kind": "skill", "path": rel, "dir": md.parent})
    if scope in ("all", "experts"):
        for kind, directory in security_gate.discover_assets(root, scope="experts"):
            if kind == "expert" and (directory / "agent" / "expert.md").is_file():
                rel = directory.relative_to(root).as_posix()
                items.append({"kind": "expert", "path": rel, "dir": directory})
    return items


def select_changed_skill_paths(root, base, catalog_items):
    """将 Git 变更文件映射到受影响的 SKILL.md 目录。"""
    root = Path(root).resolve()
    rel_files = security_gate.changed_files(root, base)
    selected = []
    seen = set()
    for rel in rel_files:
        abs_path = (root / rel).resolve()
        for item in catalog_items:
            if item["path"] in seen:
                continue
            if abs_path == item["dir"] or abs_path.is_relative_to(item["dir"]):
                selected.append(item["path"])
                seen.add(item["path"])
                break
    return sorted(selected)


def render_markdown(payload):
    s = payload["summary"]
    lines = [
        "# Tier 2 语义查重与质量评估报告",
        "",
        f"- 向量后端：`{payload['backend']}` · 索引技能总数：**{payload['catalog_size']}** · 本次评估：**{s['evaluated']}**",
        f"- 平均质量分：**{s['avg_quality']}**（低于 {payload['thresholds']['min_quality']} 分：{s['low_quality_count']} 个）",
        f"- 高度重复技能数：**{s['duplicate_skills']}**（重复对：{s['duplicate_pairs']} 组，阈值 `{payload['thresholds']['duplicate']}`）",
        f"- 门禁结果：**{s['gate_decision']}**",
        "",
    ]

    dup_pairs = payload["duplicate_pairs"]
    if dup_pairs:
        lines.extend([
            "## 高度相似 / 疑似重复技能对（Top 20）",
            "",
            "| 技能 A | 技能 B | 综合相似度 | 触发词相似度 | 正文相似度 |",
            "|---|---|---:|---:|---:|",
        ])
        for p in dup_pairs[:20]:
            lines.append(
                f"| `{p['skill_a']}` | `{p['skill_b']}` | **{p['score']:.3f}** "
                f"| {p['trigger_sim']:.3f} | {p['body_sim']:.3f} |"
            )
        lines.append("")

    low_q = [r for r in payload["results"] if r["quality"]["score"] < payload["thresholds"]["min_quality"]]
    if low_q:
        low_q.sort(key=lambda x: x["quality"]["score"])
        lines.extend([
            f"## 质量分低于 {payload['thresholds']['min_quality']} 的技能（Top 20）",
            "",
            "| 技能路径 | 类型 | 分数 | 等级 | Tokens | 主要改进项 |",
            "|---|---|---:|---|---:|---|",
        ])
        for r in low_q[:20]:
            q = r["quality"]
            hint = "; ".join(q["issues"][:2]).replace("|", "\\|")
            lines.append(
                f"| `{r['path']}` | {r['kind']} | **{q['score']}** | {q['grade']} | {q['tokens']} | {hint} |"
            )
        lines.append("")

    if not dup_pairs and not low_q:
        lines.append("本次评估技能均无高度重复项，且质量分全部达标。")
    return "\n".join(lines) + "\n"


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=ROOT, help="仓库根目录")
    parser.add_argument("--scope", choices=("all", "skills", "experts"), default="all", help="评估范围")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--changed-only", action="store_true", help="仅评估相对 --base 变更的技能（与全库比对）")
    group.add_argument("--all", action="store_true", help="评估范围内全部技能")
    group.add_argument("--paths", nargs="+", type=Path, help="显式指定待评估的技能目录")
    parser.add_argument("--base", default="HEAD~1", help="增量评估的 Git 基线")
    parser.add_argument("--backend", choices=("auto", "tfidf", "embedding"), default="auto", help="向量后端")
    parser.add_argument("--cache", type=Path, help="Embedding 增量缓存 JSON 路径")
    parser.add_argument("--top-k", type=int, default=3, help="每个技能输出的邻近干扰项数量")
    parser.add_argument("--dup-threshold", type=float, default=0.85, help="高度重复判定阈值")
    parser.add_argument("--decoy-threshold", type=float, default=0.45, help="邻近干扰项收录阈值")
    parser.add_argument("--min-quality", type=int, default=70, help="质量分参考及格线（默认 70）")
    parser.add_argument("--fail-on-dup", action="store_true", help="命中高度重复时返回退出码 2")
    parser.add_argument("--fail-on-quality", action="store_true", help="质量分低于 --min-quality 时返回退出码 2")
    parser.add_argument("--out", type=Path, help="输出完整 JSON 报告")
    parser.add_argument("--markdown", type=Path, help="输出 Markdown 摘要")
    parser.add_argument("--decoys-out", type=Path, help="导出供 Tier 3 使用的 decoys.json")
    args = parser.parse_args(argv)

    root = args.root.resolve()
    try:
        # 按独立技能池（skills/）与专家整体池（experts/）分别建立索引并池内查重
        catalog = discover_all_units(root, scope="all")
        if args.changed_only:
            target_paths = select_changed_skill_paths(root, args.base, catalog)
            if args.scope != "all":
                allowed = {item["path"] for item in discover_all_units(root, scope=args.scope)}
                target_paths = [p for p in target_paths if p in allowed]
        elif args.all:
            target_paths = [item["path"] for item in discover_all_units(root, scope=args.scope)]
        else:
            target_paths = []
            by_dir = {item["dir"]: item["path"] for item in catalog}
            for p in args.paths:
                resolved = (root / p).resolve() if not p.is_absolute() else p.resolve()
                is_expert = (resolved / "agent" / "expert.md").is_file()
                if not is_expert and not (resolved / "SKILL.md").is_file():
                    raise ValueError(f"指定目录缺少 SKILL.md 或 agent/expert.md：{p}")
                if resolved not in by_dir:
                    rel = resolved.relative_to(root).as_posix() if resolved.is_relative_to(root) else str(resolved)
                    catalog.append({"kind": "expert" if is_expert else "skill", "path": rel, "dir": resolved})
                    by_dir[resolved] = rel
                target_paths.append(by_dir[resolved])

        sim_report = compute_catalog_similarity(
            catalog,
            target_paths=target_paths,
            backend=args.backend,
            cache_path=args.cache,
            top_k=args.top_k,
            dup_threshold=args.dup_threshold,
            decoy_threshold=args.decoy_threshold,
        )

        by_path = {item["path"]: item for item in catalog}
        results = []
        decoys_map = {}
        for path in target_paths:
            item = by_path[path]
            q = score_expert(item["dir"]) if item["kind"] == "expert" else score_skill(item["dir"])
            sim = sim_report["per_skill"].get(path, {})
            decoys_map[path] = sim.get("decoys", [])
            results.append({
                "path": path,
                "kind": item["kind"],
                "name": sim.get("name", item["dir"].name),
                "content_sha256": sim.get("content_sha256"),
                "quality": q,
                "similarity": {
                    "max_similarity": sim.get("max_similarity", 0.0),
                    "is_duplicate": sim.get("is_duplicate", False),
                    "top_neighbors": sim.get("top_neighbors", []),
                },
            })

        avg_q = round(sum(r["quality"]["score"] for r in results) / len(results), 1) if results else 100.0
        low_q_cnt = sum(1 for r in results if r["quality"]["score"] < args.min_quality)
        dup_skills = sum(1 for r in results if r["similarity"]["is_duplicate"])

        failed_reasons = []
        if args.fail_on_dup and dup_skills > 0:
            failed_reasons.append(f"{dup_skills} 个技能命中高度重复")
        if args.fail_on_quality and low_q_cnt > 0:
            failed_reasons.append(f"{low_q_cnt} 个技能质量分低于 {args.min_quality}")

        code = 2 if failed_reasons else 0
        decision = "FAILED (" + "; ".join(failed_reasons) + ")" if failed_reasons else "PASS"

        summary = {
            "evaluated": len(results),
            "avg_quality": avg_q,
            "low_quality_count": low_q_cnt,
            "duplicate_skills": dup_skills,
            "duplicate_pairs": len(sim_report["duplicate_pairs"]),
            "gate_decision": decision,
        }
        payload = {
            "backend": sim_report["backend"],
            "catalog_size": sim_report["catalog_size"],
            "thresholds": {
                "duplicate": args.dup_threshold,
                "decoy": args.decoy_threshold,
                "min_quality": args.min_quality,
            },
            "summary": summary,
            "duplicate_pairs": sim_report["duplicate_pairs"],
            "results": results,
        }

        if args.out:
            args.out.parent.mkdir(parents=True, exist_ok=True)
            args.out.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        if args.markdown:
            args.markdown.parent.mkdir(parents=True, exist_ok=True)
            args.markdown.write_text(render_markdown(payload), encoding="utf-8")
        if args.decoys_out:
            args.decoys_out.parent.mkdir(parents=True, exist_ok=True)
            args.decoys_out.write_text(json.dumps(decoys_map, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

        print(json.dumps(summary, ensure_ascii=False))
        return code
    except (OSError, ValueError, KeyError, TypeError) as err:
        print(f"Tier 2 执行失败：{err}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
