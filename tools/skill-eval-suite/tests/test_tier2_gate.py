import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

import tier2_gate  # noqa: E402
from tier2.quality import score_skill  # noqa: E402
from tier2.similarity import compute_catalog_similarity  # noqa: E402


class Tier2GateTests(unittest.TestCase):
    def test_high_quality_skill_scores_A(self):
        with tempfile.TemporaryDirectory() as tmp:
            skill_dir = Path(tmp) / "good-skill"
            skill_dir.mkdir()
            (skill_dir / "references").mkdir()
            (skill_dir / "references/guide.md").write_text("# Guide\n", encoding="utf-8")
            (skill_dir / "SKILL.md").write_text(
                "---\n"
                "name: good-skill\n"
                "description: 当用户需要整理会议纪要与周报时触发，输出结构化 Markdown 文档。\n"
                "metadata:\n"
                '  prompt_examples: ["帮我整理今天的会议纪要"]\n'
                "---\n\n"
                "# 会议纪要助手\n\n"
                "详细模板见 `references/guide.md`。\n\n"
                "## 执行前确认\n"
                "依赖用户提供原始会议记录；若缺少议题需先询问确认，失败时输出缺失字段清单。\n\n"
                "## 边界\n"
                "- 不编造会议结论\n"
                "- 不自动对外发送邮件\n",
                encoding="utf-8",
            )
            res = score_skill(skill_dir)
            self.assertGreaterEqual(res["score"], 90)
            self.assertEqual(res["grade"], "A")
            self.assertEqual(res["broken_refs"], [])
            self.assertEqual(res["intra_duplicates"], [])

    def test_broken_ref_and_intra_duplicate_penalized(self):
        with tempfile.TemporaryDirectory() as tmp:
            skill_dir = Path(tmp) / "dup-skill"
            skill_dir.mkdir()
            repeated = (
                "这是一段非常长而且完全重复的技能说明段落，用于验证单技能内部冗余检测功能是否能够准确捕获重复复制的指导文本内容。"
                "这是一段非常长而且完全重复的技能说明段落，用于验证单技能内部冗余检测功能。"
            )
            (skill_dir / "SKILL.md").write_text(
                "---\nname: dup-skill\ndescription: 短描述\n---\n\n"
                "请参考 `references/missing.md`。\n\n"
                f"{repeated}\n\n{repeated}\n",
                encoding="utf-8",
            )
            res = score_skill(skill_dir)
            self.assertLess(res["score"], 70)
            self.assertIn("references/missing.md", res["broken_refs"])
            self.assertEqual(len(res["intra_duplicates"]), 1)

    def test_inter_skill_similarity_detects_duplicates_and_decoys(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            skills = {
                "skills/cat/mail-a": (
                    "---\nname: mail-a\n"
                    "description: 当用户需要撰写商务邮件、回复客户邮件和润色英文邮件时使用。\n"
                    "---\n\n# 商务邮件助手\n帮助用户撰写、润色和回复正式商务邮件，检查收件人与抄送范围。\n"
                ),
                "skills/cat/mail-b": (
                    "---\nname: mail-b\n"
                    "description: 当用户需要撰写商务邮件、回复客户邮件和润色英文邮件时使用。\n"
                    "---\n\n# 商务邮件写作\n帮助用户撰写、润色和回复正式商务邮件，检查收件人与抄送范围。\n"
                ),
                "skills/cat/sql-opt": (
                    "---\nname: sql-opt\n"
                    "description: 当用户需要优化 PostgreSQL 慢查询、分析执行计划 EXPLAIN 和建索引时使用。\n"
                    "---\n\n# SQL 性能调优\n分析 PostgreSQL EXPLAIN ANALYZE 执行计划并给出索引优化建议。\n"
                ),
            }
            catalog = []
            for rel, content in skills.items():
                d = root / rel
                d.mkdir(parents=True)
                (d / "SKILL.md").write_text(content, encoding="utf-8")
                catalog.append({"path": rel, "kind": "skill", "dir": d})

            report = compute_catalog_similarity(
                catalog, backend="tfidf", dup_threshold=0.80, decoy_threshold=0.40
            )
            self.assertEqual(report["backend"], "tfidf")
            self.assertEqual(len(report["duplicate_pairs"]), 1)
            pair = report["duplicate_pairs"][0]
            self.assertEqual({pair["skill_a"], pair["skill_b"]}, {"skills/cat/mail-a", "skills/cat/mail-b"})
            self.assertFalse(report["per_skill"]["skills/cat/sql-opt"]["is_duplicate"])
            self.assertIn("skills/cat/mail-b", report["per_skill"]["skills/cat/mail-a"]["decoys"])

    def test_cli_exports_reports_and_decoys_and_respects_fail_flags(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for name in ("s1", "s2"):
                d = root / "skills" / "demo" / name
                d.mkdir(parents=True)
                (d / "SKILL.md").write_text(
                    f"---\nname: {name}\ndescription: 当用户需要生成合同审查清单与条款风险提示时触发。\n---\n\n"
                    "## 边界\n- 仅做辅助审查，需人工确认\n",
                    encoding="utf-8",
                )
            out_json = root / "t2.json"
            out_md = root / "t2.md"
            out_decoys = root / "decoys.json"
            code = tier2_gate.main([
                "--root", str(root),
                "--all",
                "--dup-threshold", "0.80",
                "--fail-on-dup",
                "--out", str(out_json),
                "--markdown", str(out_md),
                "--decoys-out", str(out_decoys),
            ])
            self.assertEqual(code, 2)
            data = json.loads(out_json.read_text(encoding="utf-8"))
            self.assertEqual(data["summary"]["duplicate_pairs"], 1)
            self.assertIn("Tier 2 语义查重与质量评估报告", out_md.read_text(encoding="utf-8"))
            decoys = json.loads(out_decoys.read_text(encoding="utf-8"))
            self.assertIn("skills/demo/s2", decoys["skills/demo/s1"])

    def test_expert_evaluated_as_whole_and_isolated_from_skill_pool(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # 独立技能
            s_dir = root / "skills" / "研发交付" / "codebase-design"
            s_dir.mkdir(parents=True)
            shared_skill = (
                "---\nname: codebase-design\n"
                "description: 当用户需要设计代码库模块边界与架构方案时触发。\n---\n\n"
                "## 边界\n- 先确认约束再修改代码\n"
            )
            (s_dir / "SKILL.md").write_text(shared_skill, encoding="utf-8")

            # 专家整体：内部包含一个复用的技能和一个极短的编排子技能
            e_dir = root / "experts" / "产品与研发" / "demo-expert"
            (e_dir / "agent").mkdir(parents=True)
            (e_dir / "skills" / "codebase-design").mkdir(parents=True)
            (e_dir / "skills" / "tiny-router").mkdir(parents=True)
            (e_dir / "expert.json").write_text(
                json.dumps({"name": "研发架构专家", "description": "负责研发架构评审、模块边界设计与工作流编排的综合专家"}),
                encoding="utf-8",
            )
            (e_dir / "agent" / "expert.md").write_text(
                "# 研发架构专家\n\n## 技能路由\n- `codebase-design`：架构设计\n- `tiny-router`：触发路由\n\n"
                "## 安全边界\n- 未经人工确认不执行破坏性操作，异常时停止并汇报。\n",
                encoding="utf-8",
            )
            (e_dir / "skills" / "codebase-design" / "SKILL.md").write_text(shared_skill, encoding="utf-8")
            (e_dir / "skills" / "tiny-router" / "SKILL.md").write_text("---\nname: 路由\ndescription: 触发\n---\n短路由\n", encoding="utf-8")

            out_json = root / "t2.json"
            code = tier2_gate.main(["--root", str(root), "--all", "--fail-on-dup", "--fail-on-quality", "--out", str(out_json)])
            self.assertEqual(code, 0)
            data = json.loads(out_json.read_text(encoding="utf-8"))
            self.assertEqual(data["summary"]["evaluated"], 2)
            self.assertEqual(data["summary"]["duplicate_pairs"], 0)
            expert_res = next(r for r in data["results"] if r["kind"] == "expert")
            self.assertGreaterEqual(expert_res["quality"]["score"], 90)


if __name__ == "__main__":
    unittest.main()
