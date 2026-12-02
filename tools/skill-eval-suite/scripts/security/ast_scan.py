#!/usr/bin/env python3
"""Python AST 静态反绕过扫描（纯标准库 ast，零外部依赖）。

弥补正则扫描容易被 import 别名（import os as o; o.system(...)）、
跨行参数（subprocess.run(..., shell=True)）或 builtins 间接调用绕过的短板。
"""
import ast

SAFE_YAML_LOADERS = {"SafeLoader", "CSafeLoader", "BaseLoader", "CBaseLoader", "UniqueLoader"}
SUBPROCESS_FUNCS = {"run", "call", "Popen", "check_output", "check_call", "getoutput", "getstatusoutput"}


def _resolve_call_name(node, aliases):
    """解析调用节点的规范名，如 o.system -> os.system，p -> subprocess.Popen。"""
    if isinstance(node, ast.Name):
        return aliases.get(node.id, node.id)
    if isinstance(node, ast.Attribute):
        parts = [node.attr]
        cur = node.value
        while isinstance(cur, ast.Attribute):
            parts.append(cur.attr)
            cur = cur.value
        if isinstance(cur, ast.Name):
            root = aliases.get(cur.id, cur.id)
            parts.append(root)
            return ".".join(reversed(parts))
    return ""


def _has_shell_true(call_node):
    for kw in call_node.keywords:
        if kw.arg == "shell" and isinstance(kw.value, ast.Constant) and kw.value.value is True:
            return True
    return False


def _has_safe_yaml_loader(call_node):
    for kw in call_node.keywords:
        if kw.arg == "Loader":
            name = ""
            if isinstance(kw.value, ast.Name):
                name = kw.value.id
            elif isinstance(kw.value, ast.Attribute):
                name = kw.value.attr
            if name in SAFE_YAML_LOADERS:
                return True
    return False


def scan_python_ast(text, rel, in_test=False):
    """对 Python 源码执行 AST 解析，返回 finding 列表。语法无法解析时静默交由上层文本扫描处理。"""
    try:
        tree = ast.parse(text, filename=rel)
    except SyntaxError:
        return []

    aliases = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                aliases[alias.asname or alias.name] = alias.name
        elif isinstance(node, ast.ImportFrom):
            mod = node.module or ""
            for alias in node.names:
                target = f"{mod}.{alias.name}" if mod else alias.name
                aliases[alias.asname or alias.name] = target

    lines = text.splitlines()
    findings = []

    def add(rule, severity, lineno, why):
        ev = lines[lineno - 1].strip()[:200] if 0 < lineno <= len(lines) else ""
        sev = "low" if in_test else severity
        findings.append({
            "rule": rule,
            "severity": sev,
            "file": rel,
            "line": lineno,
            "evidence": ev,
            "why": why + ("（位于测试文件）" if in_test else ""),
        })

    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        fq = _resolve_call_name(node.func, aliases)
        if not fq:
            continue
        lineno = getattr(node, "lineno", 0)

        if fq in ("os.system", "os.popen"):
            add("ast-command-shell", "high", lineno, f"AST 检测到系统 shell 调用（{fq}）")
        elif fq in ("eval", "exec", "builtins.eval", "builtins.exec", "__import__", "builtins.__import__"):
            add("ast-dynamic-exec", "high", lineno, f"AST 检测到动态代码执行/导入（{fq}）")
        elif fq.startswith("subprocess.") and fq.split(".")[-1] in SUBPROCESS_FUNCS and _has_shell_true(node):
            add("ast-shell-true", "high", lineno, f"AST 检测到跨行或别名形式的 shell=True（{fq}）")
        elif fq in ("pickle.loads", "pickle.load", "marshal.loads", "marshal.load"):
            add("ast-unsafe-deserialize", "medium", lineno, f"AST 检测到不安全反序列化调用（{fq}）")
        elif fq == "yaml.load" and not _has_safe_yaml_loader(node):
            add("ast-unsafe-deserialize", "high", lineno, "AST 检测到未指定 SafeLoader 的 yaml.load")

    return findings
