#!/usr/bin/env python3
"""
生成鸿蒙分层图标（Adaptive Icon）。

[INPUT]: 依赖 assets/app-icon-1024.png（品牌原图，自带圆角与深色底）。
[OUTPUT]: harmony/AppScope/resources/base/media/app_icon.png（1024，单层图标）
          与 harmony/entry/src/main/resources/base/media/startIcon.png（216，启动图标）。
[POS]: 鸿蒙图标资源的唯一生成入口；改品牌图后重跑本脚本，不要手改 png。
[PROTOCOL]:
  **用单层图标，不用分层图标。** 与桌面端鸿蒙工程一致。

  分层图标（layered-image）的规范是「前景 + 背景叠加后只取中间 2/3 显示」：
  288 的画布只露中间 192，再套系统遮罩。我们的品牌图是满画布的猴脸特写，
  按 192 裁切会把脸四周切掉一圈，桌面图标看起来就是「头像被裁歪」。
  单层图标不做这一步裁切，原图自带圆角与留白，显示即所见。
"""

from PIL import Image
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "assets/app-icon-1024.png"

ENTRY_MEDIA = ROOT / "harmony/entry/src/main/resources/base/media"
APPSCOPE_MEDIA = ROOT / "harmony/AppScope/resources/base/media"

def load_source() -> Image.Image:
    """读品牌图，**保留原始 alpha**。

    原图四角是透明的（已经做出了圆角），这正是桌面端图标的样子。
    不要把它填成实心底：填了会变成一张方形图，系统的圆角就没了。
    """
    return Image.open(SOURCE).convert("RGBA")


def write(image: Image.Image, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path, "PNG", optimize=True)
    print(f"  {path.relative_to(ROOT)}  {image.size[0]}x{image.size[1]}")


def main() -> None:
    source = load_source()
    print("生成鸿蒙图标：")
    write(source.resize((1024, 1024), Image.LANCZOS), APPSCOPE_MEDIA / "app_icon.png")
    write(source.resize((216, 216), Image.LANCZOS), ENTRY_MEDIA / "startIcon.png")


if __name__ == "__main__":
    main()
