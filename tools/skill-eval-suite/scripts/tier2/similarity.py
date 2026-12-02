#!/usr/bin/env python3
"""Tier 2 跨技能语义查重与干扰项（Decoys）生成器（对标 SkillEvaluator similarity-check + select-decoys）。

双后端设计：
  - embedding 后端：配置 EMBEDDING_API_BASE + EMBEDDING_API_KEY 时调用 OpenAI 兼容 /v1/embeddings，
    按 content_sha256 做增量缓存（仅用 Python 标准库 urllib，无外部 SDK 依赖）。
  - tfidf 离线后端（默认兜底）：纯标准库中英文混合 TF-IDF（中文 2-gram + 英文词项）稀疏向量，
    零网络、零费用、秒级完成 655 个技能全量比对。

双通道相似度：
  - trigger_sim：name + description + prompt_examples（捕获路由触发冲突）
  - body_sim   ：SKILL.md 正文（捕获功能内容重复）
  - score      ：0.6 * trigger_sim + 0.4 * body_sim
"""
import hashlib
import json
import math
import os
import re
import urllib.error
import urllib.request
from collections import Counter
from pathlib import Path

from .quality import parse_skill_markdown

EN_WORD_RE = re.compile(r"[a-z][a-z0-9_-]{1,30}")
CJK_RUN_RE = re.compile(r"[\u4e00-\u9fff]{2,}")
STOPWORDS = {
    "the", "and", "for", "with", "that", "this", "from", "when", "user", "users",
    "skill", "skills", "use", "using", "into", "your", "will", "should", "must",
    "can", "are", "not", "all", "any", "file", "files", "markdown", "json", "yaml",
    "用户", "技能", "使用", "支持", "进行", "提供", "根据", "生成", "处理", "需要",
    "可以", "如果", "以及", "或者", "相关", "内容", "信息", "方式", "步骤", "结果",
}


def extract_skill_texts(skill_dir):
    """提取用于双通道向量化的 trigger 文本与 body 文本。"""
    skill_md = Path(skill_dir) / "SKILL.md"
    raw = skill_md.read_text(encoding="utf-8-sig", errors="replace")
    digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()
    front, body = parse_skill_markdown(raw)
    name = str(front.get("name") or Path(skill_dir).name)
    desc = str(front.get("description") or "")
    examples = front.get("prompt_examples") or []
    if isinstance(examples, list):
        ex_text = " ".join(str(x) for x in examples)
    else:
        ex_text = str(examples)
    trigger_text = f"{name}\n{desc}\n{ex_text}".strip()
    # 去掉大段围栏代码，保留自然语言指令与标题结构用于功能语义对比
    body_clean = re.sub(r"```.*?```", " ", body, flags=re.S)
    body_text = re.sub(r"\s+", " ", body_clean).strip()[:4000]
    return {
        "name": name,
        "content_sha256": digest,
        "trigger_text": trigger_text,
        "body_text": body_text or trigger_text,
    }


def extract_expert_texts(expert_dir):
    """以专家整体为单元提取 trigger 文本（名称+描述+内置技能清单）与 body 文本（expert.md 主体）。"""
    expert_dir = Path(expert_dir)
    prompt_path = expert_dir / "agent" / "expert.md"
    manifest_path = expert_dir / "expert.json"
    prompt_raw = prompt_path.read_text(encoding="utf-8-sig", errors="replace") if prompt_path.is_file() else ""
    manifest_raw = manifest_path.read_text(encoding="utf-8-sig", errors="replace") if manifest_path.is_file() else ""
    manifest = {}
    try:
        parsed = json.loads(manifest_raw) if manifest_raw.strip() else {}
        if isinstance(parsed, dict):
            manifest = parsed
    except ValueError:
        pass

    name = str(manifest.get("name") or expert_dir.name)
    desc = str(manifest.get("description") or "")
    embedded_names = []
    skills_dir = expert_dir / "skills"
    if skills_dir.is_dir():
        for md in sorted(skills_dir.glob("*/SKILL.md")):
            front, _ = parse_skill_markdown(md.read_text(encoding="utf-8-sig", errors="replace"))
            embedded_names.append(str(front.get("name") or md.parent.name))

    digest = hashlib.sha256((manifest_raw + "\0" + prompt_raw + "\0" + ",".join(embedded_names)).encode("utf-8")).hexdigest()
    trigger_text = f"{name}\n{desc}\n{' '.join(embedded_names)}".strip()
    body_clean = re.sub(r"```.*?```", " ", prompt_raw, flags=re.S)
    body_text = re.sub(r"\s+", " ", body_clean).strip()[:4000]
    return {
        "name": name,
        "content_sha256": digest,
        "trigger_text": trigger_text or name,
        "body_text": body_text or trigger_text or name,
    }


def extract_item_texts(item):
    if item.get("kind") == "expert":
        return extract_expert_texts(item["dir"])
    return extract_skill_texts(item["dir"])


def tokenize(text):
    """中英文混合分词：英文单词 + 中文 2-gram / 3-gram。"""
    low = (text or "").lower()
    tokens = [w for w in EN_WORD_RE.findall(low) if w not in STOPWORDS]
    for run in CJK_RUN_RE.findall(low):
        n = len(run)
        for i in range(n - 1):
            bg = run[i:i + 2]
            if bg not in STOPWORDS:
                tokens.append(bg)
        for i in range(n - 2):
            tokens.append(run[i:i + 3])
    return tokens


def build_tfidf_vectors(texts):
    """将一组文本转为 L2 归一化的稀疏 TF-IDF 字典向量。"""
    doc_tokens = [tokenize(t) for t in texts]
    n_docs = max(len(doc_tokens), 1)
    df = Counter()
    for toks in doc_tokens:
        for term in set(toks):
            df[term] += 1
    vectors = []
    for toks in doc_tokens:
        tf = Counter(toks)
        total = max(len(toks), 1)
        vec = {}
        norm_sq = 0.0
        for term, count in tf.items():
            idf = math.log((n_docs + 1) / (df[term] + 1)) + 1.0
            weight = (count / total) * idf
            vec[term] = weight
            norm_sq += weight * weight
        norm = math.sqrt(norm_sq) or 1.0
        vectors.append({k: v / norm for k, v in vec.items()})
    return vectors


def sparse_cosine(v1, v2):
    if not v1 or not v2:
        return 0.0
    if len(v1) > len(v2):
        v1, v2 = v2, v1
    return sum(val * v2.get(k, 0.0) for k, val in v1.items())


def dense_cosine(v1, v2):
    if not v1 or not v2 or len(v1) != len(v2):
        return 0.0
    dot = sum(a * b for a, b in zip(v1, v2))
    n1 = math.sqrt(sum(a * a for a in v1)) or 1.0
    n2 = math.sqrt(sum(b * b for b in v2)) or 1.0
    return dot / (n1 * n2)


def fetch_embeddings_batch(texts, api_base, api_key, model, batch_size=32, timeout=30):
    """调用 OpenAI 兼容 /v1/embeddings 接口获取稠密向量。"""
    url = api_base.rstrip("/")
    if not url.endswith("/embeddings"):
        url = url + "/embeddings"
    results = []
    for i in range(0, len(texts), batch_size):
        chunk = [t[:6000] if t else "empty" for t in texts[i:i + batch_size]]
        payload = json.dumps({"model": model, "input": chunk}).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=payload,
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {api_key}",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        items = sorted(data.get("data", []), key=lambda x: x.get("index", 0))
        results.extend(item["embedding"] for item in items)
    return results


def compute_catalog_similarity(
    catalog_items,
    target_paths=None,
    backend="auto",
    cache_path=None,
    top_k=3,
    dup_threshold=0.85,
    decoy_threshold=0.55,
):
    """计算目标技能与全库技能的双通道相似度，输出重复告警与 Tier 3 Decoys 清单。

    catalog_items: [{"path": str, "kind": str, "dir": Path}, ...]
    """
    api_base = os.environ.get("EMBEDDING_API_BASE", "").strip()
    api_key = os.environ.get("EMBEDDING_API_KEY", "").strip()
    embed_model = os.environ.get("EMBEDDING_MODEL", "text-embedding-3-small").strip()

    use_embedding = (backend == "embedding") or (backend == "auto" and bool(api_base and api_key))
    if backend == "embedding" and not (api_base and api_key):
        raise ValueError("指定 --backend embedding 时必须配置 EMBEDDING_API_BASE 与 EMBEDDING_API_KEY")

    extracted = []
    for item in catalog_items:
        info = extract_item_texts(item)
        extracted.append({**item, **info})

    actual_backend = "embedding" if use_embedding else "tfidf"
    if use_embedding:
        cache = {}
        if cache_path and Path(cache_path).is_file():
            try:
                raw_cache = json.loads(Path(cache_path).read_text(encoding="utf-8"))
                if raw_cache.get("model") == embed_model:
                    cache = raw_cache.get("entries", {})
            except (OSError, ValueError):
                cache = {}

        missing_idx = [i for i, e in enumerate(extracted) if e["content_sha256"] not in cache]
        if missing_idx:
            trig_vecs = fetch_embeddings_batch(
                [extracted[i]["trigger_text"] for i in missing_idx], api_base, api_key, embed_model
            )
            body_vecs = fetch_embeddings_batch(
                [extracted[i]["body_text"] for i in missing_idx], api_base, api_key, embed_model
            )
            for idx, tv, bv in zip(missing_idx, trig_vecs, body_vecs):
                cache[extracted[idx]["content_sha256"]] = {"trigger": tv, "body": bv}
            if cache_path:
                cp = Path(cache_path)
                cp.parent.mkdir(parents=True, exist_ok=True)
                cp.write_text(json.dumps({"model": embed_model, "entries": cache}), encoding="utf-8")

        trigger_vecs = [cache[e["content_sha256"]]["trigger"] for e in extracted]
        body_vecs = [cache[e["content_sha256"]]["body"] for e in extracted]
        sim_fn = dense_cosine
    else:
        trigger_vecs = build_tfidf_vectors([e["trigger_text"] for e in extracted])
        body_vecs = build_tfidf_vectors([e["body_text"] for e in extracted])
        sim_fn = sparse_cosine

    target_set = set(target_paths) if target_paths is not None else {e["path"] for e in extracted}
    per_skill = {}
    duplicate_pairs = []
    seen_pairs = set()

    for i, item in enumerate(extracted):
        if item["path"] not in target_set:
            continue
        neighbors = []
        for j, other in enumerate(extracted):
            if i == j or item.get("kind") != other.get("kind"):
                continue
            t_sim = sim_fn(trigger_vecs[i], trigger_vecs[j])
            b_sim = sim_fn(body_vecs[i], body_vecs[j])
            combined = 0.6 * t_sim + 0.4 * b_sim
            if combined >= decoy_threshold or t_sim >= dup_threshold or b_sim >= dup_threshold:
                neighbors.append({
                    "path": other["path"],
                    "name": other["name"],
                    "kind": other["kind"],
                    "score": round(combined, 4),
                    "trigger_sim": round(t_sim, 4),
                    "body_sim": round(b_sim, 4),
                })
        neighbors.sort(key=lambda x: x["score"], reverse=True)
        top_neighbors = neighbors[:top_k]
        max_score = top_neighbors[0]["score"] if top_neighbors else 0.0
        is_dup = any(
            n["score"] >= dup_threshold or n["trigger_sim"] >= dup_threshold or n["body_sim"] >= dup_threshold
            for n in top_neighbors
        )
        per_skill[item["path"]] = {
            "name": item["name"],
            "content_sha256": item["content_sha256"],
            "max_similarity": max_score,
            "is_duplicate": is_dup,
            "top_neighbors": top_neighbors,
            "decoys": [n["path"] for n in top_neighbors],
        }
        for n in top_neighbors:
            if n["score"] >= dup_threshold or n["trigger_sim"] >= dup_threshold or n["body_sim"] >= dup_threshold:
                pair_key = tuple(sorted((item["path"], n["path"])))
                if pair_key not in seen_pairs:
                    seen_pairs.add(pair_key)
                    duplicate_pairs.append({
                        "skill_a": pair_key[0],
                        "skill_b": pair_key[1],
                        "score": n["score"],
                        "trigger_sim": n["trigger_sim"],
                        "body_sim": n["body_sim"],
                    })

    duplicate_pairs.sort(key=lambda x: x["score"], reverse=True)
    return {
        "backend": actual_backend,
        "catalog_size": len(extracted),
        "thresholds": {"duplicate": dup_threshold, "decoy": decoy_threshold},
        "duplicate_pairs": duplicate_pairs,
        "per_skill": per_skill,
    }
