#!/usr/bin/env python3
# [INPUT]: 依赖 fontTools 与 Feather 4.29.2（MIT）的 ttf / glyphmap，首次运行需要联网。
# [OUTPUT]: assets/fonts/MonkeyIcon.ttf，并同步到 Android / iOS / HarmonyOS 三端资源目录。
# [POS]: 图标字体的唯一来源；改图标只需改 GLYPHS 后重跑本脚本。
# [PROTOCOL]: GLYPHS 的键名必须与 src/ui/IconGlyph.tsx 的 ICON_GLYPHS 一一对应，
#             码点由 Feather glyphmap 决定，脚本跑完会把结果打印出来供核对。
"""
用法：
    python3 scripts/generate-icon-font.py

为什么子集化：
- 完整 Feather 有 287 个字形、约 55KB；我们只用十来个，子集后 2KB 出头。
- 只带用到的字形也顺带避免了「字体里藏着一堆没用的图形」这种审计疑问。

为什么改名：
- 字体族名改成 MonkeyIcon，避免与用户设备上可能已安装的 Feather 冲突；
  同名时系统会优先用已安装的那份，字形版本对不上就显示错图标。
"""

import json
import urllib.request
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parent.parent

FEATHER_VERSION = "4.29.2"
CDN = f"https://unpkg.com/feather-icons@{FEATHER_VERSION}/dist/icons"
FONT_URL = "https://unpkg.com/@react-native-vector-icons/feather@14.0.0/fonts/Feather.ttf"
GLYPHMAP_URL = "https://unpkg.com/@react-native-vector-icons/feather@14.0.0/glyphmaps/Feather.json"

FAMILY = "MonkeyIcon"

# 需要打包的字形。键名即 IconGlyph 的 name，值必须存在于 Feather glyphmap。
GLYPHS = [
    # 发送键的箭头：字体字形比 View 几何画的细线更沉，圆角方块里更稳
    "arrow-up",
    "check",
    "chevron-down",
    "chevron-up",
    "circle",
    "copy",
    "disc",
    "edit-2",
    "plus",
    "refresh-cw",
    # 底部 dock 的「设置」：Feather 的 settings 就是齿轮，
    # 比自绘的两条滑轨更像「设置」，也不会被误认成筛选。
    "settings",
    "x",
]

# 字体落地的三个位置；鸿蒙的族名由 Index.ets 的 fontResourceByFontFamily 指定。
TARGETS = [
    ROOT / "assets" / "fonts" / "MonkeyIcon.ttf",
    ROOT / "android" / "app" / "src" / "main" / "assets" / "fonts" / "MonkeyIcon.ttf",
    ROOT / "ios" / "MonkeyAiChat" / "Fonts" / "MonkeyIcon.ttf",
    ROOT / "harmony" / "entry" / "src" / "main" / "resources" / "rawfile" / "fonts" / "MonkeyIcon.ttf",
]

CACHE = ROOT / ".cache" / "iconfont"


def fetch(url: str, name: str) -> Path:
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / name
    if not path.exists():
        with urllib.request.urlopen(url) as response:
            path.write_bytes(response.read())
    return path


def rename(font: TTFont, family: str) -> None:
    """把 name 表的族名/全名/PostScript 名统一改成 family。"""
    values = {1: family, 2: "Regular", 3: f"{family}-Regular", 4: family, 6: family, 16: family}
    for record in font["name"].names:
        if record.nameID in values:
            record.string = values[record.nameID]
        elif record.nameID == 5:
            record.string = "Version 1.000 (Feather subset)"


def main() -> None:
    glyphmap = json.loads(fetch(GLYPHMAP_URL, "Feather.json").read_text())
    missing = [name for name in GLYPHS if name not in glyphmap]
    if missing:
        raise SystemExit(f"Feather {FEATHER_VERSION} 里没有这些字形：{missing}")

    codepoints = [glyphmap[name] for name in GLYPHS]

    font = subset.load_font(str(fetch(FONT_URL, "Feather.ttf")), subset.Options())
    options = subset.Options()
    # 保留全部 name 记录再统一改名，否则改名后 name 表可能只剩一部分语言
    options.name_IDs = ["*"]
    options.name_legacy = True
    options.name_languages = ["*"]
    options.notdef_outline = True
    options.drop_tables = []
    subsetter = subset.Subsetter(options=options)
    subsetter.populate(unicodes=codepoints)
    subsetter.subset(font)
    rename(font, FAMILY)
    font.flavor = None

    out = TARGETS[0]
    font.save(out)
    for target in TARGETS[1:]:
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(out.read_bytes())

    print(f"{out.name}: {len(GLYPHS)} 个字形，{out.stat().st_size} 字节，族名 {FAMILY}")
    print("对照 src/ui/IconGlyph.tsx 的 ICON_GLYPHS：")
    for name in GLYPHS:
        print(f"  {name:14} 0x{glyphmap[name]:04x}")


if __name__ == "__main__":
    main()
