#!/usr/bin/env python3
"""
生成鸿蒙图标资源。

[INPUT]: 依赖 assets/ 下三张源图，缺一不可：
          - app-icon-1024.png          品牌方图（自带圆角与深色底），用于启动页图标
          - app-icon-foreground.png    分层图标前景（设计交付，1024，RGBA）
          - app-icon-background.png    分层图标背景（设计交付，1024，RGB 无 alpha）
[OUTPUT]: 两个鸿蒙工程的 AppScope/resources/base/media/ 下
          - foreground.png / background.png / layered_image.json（应用图标，分层）
          手机工程另有 entry/.../media/startIcon.png（216，启动页图标）
[POS]: 鸿蒙图标资源的唯一生成入口；换图标只需替换 assets 里的源图后重跑，
       不要手改 resources 下的 png 与 json。
[PROTOCOL]:
  **应用图标用分层图标（layered-image），这是应用市场审核 2.1.4.3.1 的硬性要求：**
  前景与背景各 1024×1024，禁止在资源里预切圆角、禁止加内边距，
  背景层不允许有透明像素。系统会在运行时叠加两层、取中间 2/3 再套设备遮罩。

  前景主体必须**满画布**交付——由设计在 1024 画布上自行安排好主体大小与位置，
  我们不能在脚本里把它缩小到 2/3 再补白，那等于额外加了内边距，同样不合规。

  app.json5 与 module.json5 的 icon 两处都要写 "$media:layered_image"：
  module.json5 优先级更高，只改 app.json5 不生效。
"""

from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
REPO = ROOT.parent
ASSETS = ROOT / "assets"

# 手机工程（RNOH，entry 模块）
MOBILE_APPSCOPE = ROOT / "harmony/AppScope/resources/base/media"
MOBILE_ENTRY_MEDIA = ROOT / "harmony/entry/src/main/resources/base/media"
# 桌面 2in1 工程（仓库根的 harmony/，electron 模块）
DESKTOP_APPSCOPE = REPO / "harmony/AppScope/resources/base/media"

START_ICON_SIZE = 216

LAYERED_IMAGE_JSON = """{
  "layered-image": {
    "background": "$media:background",
    "foreground": "$media:foreground"
  }
}
"""


def load(path: Path, mode: str) -> Image.Image:
    if not path.exists():
        raise SystemExit(f"缺少源图：{path}")
    return Image.open(path).convert(mode)


def write(image: Image.Image, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path, "PNG", optimize=True)
    print(f"  {path.relative_to(REPO)}  {image.size[0]}x{image.size[1]}")


def check_layers(foreground: Image.Image, background: Image.Image) -> None:
    """按审核标准校验，不合规直接失败，避免打出一个会被驳回的包。"""
    if foreground.size != (1024, 1024):
        raise SystemExit(f"前景必须是 1024x1024，实际 {foreground.size}")
    if background.size != (1024, 1024):
        raise SystemExit(f"背景必须是 1024x1024，实际 {background.size}")
    if background.mode != "RGB":
        raise SystemExit("背景不能带 alpha 通道（审核标准：背景层不允许透明像素）")
    if foreground.getchannel("A").getextrema()[0] != 0:
        raise SystemExit("前景必须有透明区域，否则叠上去看不到背景层")


def main() -> None:
    foreground = load(ASSETS / "app-icon-foreground.png", "RGBA")
    background = load(ASSETS / "app-icon-background.png", "RGB")
    source = load(ASSETS / "app-icon-1024.png", "RGBA")
    check_layers(foreground, background)

    print("生成鸿蒙图标：")
    targets = [MOBILE_APPSCOPE]
    if DESKTOP_APPSCOPE.parent.parent.parent.exists():
        targets.append(DESKTOP_APPSCOPE)
    for media in targets:
        write(foreground, media / "foreground.png")
        write(background, media / "background.png")
        (media / "layered_image.json").write_text(LAYERED_IMAGE_JSON, encoding="utf-8")
        print(f"  {(media / 'layered_image.json').relative_to(REPO)}")

    # 启动页图标仍是单层 png。
    write(
        source.resize((START_ICON_SIZE, START_ICON_SIZE), Image.LANCZOS),
        MOBILE_ENTRY_MEDIA / "startIcon.png",
    )


if __name__ == "__main__":
    main()
