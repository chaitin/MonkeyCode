#!/usr/bin/env python3
# [INPUT]: 依赖 assets/app-icon-1024.png（1024×1024 源图）与 Pillow。
# [OUTPUT]: 生成 Android / iOS / HarmonyOS 三端全部图标尺寸。
# [POS]: 图标生成的唯一入口；改图标只需替换源图后重跑本脚本。
# [PROTOCOL]: 源图必须是 1024×1024 不透明方形；圆角由各平台自己做。
"""
用法：
    python3 scripts/generate-icons.py

源图：assets/app-icon-1024.png（不透明方图，不要预先切圆角）

各端规则：
- Android：mipmap 五档 + 圆形图标；自适应图标用前景（内容缩放 66%）+ 纯色背景
- iOS：AppIcon.appiconset 九种尺寸，**不能有 alpha 通道**（App Store 会拒）
- HarmonyOS：AppScope 应用图标、entry 分层图标的前景/背景、启动页图标
"""

from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "assets" / "app-icon-1024.png"

# Android 传统 mipmap 尺寸
ANDROID_LEGACY = {
    "mdpi": 48,
    "hdpi": 72,
    "xhdpi": 96,
    "xxhdpi": 144,
    "xxxhdpi": 192,
}

# Android 自适应图标：前景 108dp 画布，内容占中心 72dp（66.7%）
ANDROID_ADAPTIVE = {
    "mdpi": 108,
    "hdpi": 162,
    "xhdpi": 216,
    "xxhdpi": 324,
    "xxxhdpi": 432,
}

# iOS AppIcon：文件名 -> 像素
IOS_ICONS = {
    "icon-20@2x.png": 40,
    "icon-20@3x.png": 60,
    "icon-29@2x.png": 58,
    "icon-29@3x.png": 87,
    "icon-40@2x.png": 80,
    "icon-40@3x.png": 120,
    "icon-60@2x.png": 120,
    "icon-60@3x.png": 180,
    "icon-1024.png": 1024,
}

# HarmonyOS
HARMONY = {
    "harmony/AppScope/resources/base/media/app_icon.png": 216,
    "harmony/entry/src/main/resources/base/media/startIcon.png": 216,
    "harmony/entry/src/main/resources/base/media/foreground.png": 288,
    "harmony/entry/src/main/resources/base/media/background.png": 288,
}

# 自适应/分层图标里前景内容的占比
ADAPTIVE_CONTENT_RATIO = 0.667


def load_source() -> Image.Image:
    if not SOURCE.exists():
        raise SystemExit(f"缺少源图：{SOURCE}")
    image = Image.open(SOURCE).convert("RGBA")
    if image.size != (1024, 1024):
        raise SystemExit(f"源图必须是 1024×1024，实际 {image.size}")
    return image


def downsample(source: Image.Image, size: int) -> Image.Image:
    """高质量缩放。先转 RGB 再转回，避免边缘出现灰边。"""
    return source.resize((size, size), Image.LANCZOS)


def without_alpha(image: Image.Image) -> Image.Image:
    """压到白底上并转 RGB。iOS 应用图标不允许带 alpha。"""
    if image.mode == "RGBA":
        canvas = Image.new("RGB", image.size, (255, 255, 255))
        canvas.paste(image, mask=image.split()[3])
        return canvas
    return image.convert("RGB")


def adaptive_foreground(source: Image.Image, canvas_size: int) -> Image.Image:
    """
    自适应图标前景：内容缩到画布中心的 66.7%，四周透明。
    系统会按设备形状裁切外圈，所以内容必须留足安全区。
    """
    content = int(round(canvas_size * ADAPTIVE_CONTENT_RATIO))
    scaled = downsample(source, content)
    canvas = Image.new("RGBA", (canvas_size, canvas_size), (0, 0, 0, 0))
    offset = (canvas_size - content) // 2
    canvas.paste(scaled, (offset, offset), scaled)
    return canvas


def uniform_background(source: Image.Image, size: int) -> Image.Image:
    """
    自适应图标背景：取源图四角的主色做纯色背景。
    源图本身是带圆角的深色卡片，直接用会看到二次圆角，所以取色而不是取图。
    """
    corners = []
    width, height = source.size
    probe = max(1, width // 40)
    for x, y in (
        (0, 0),
        (width - probe, 0),
        (0, height - probe),
        (width - probe, height - probe),
    ):
        block = source.crop((x, y, x + probe, y + probe)).convert("RGB")
        colors = block.getcolors(probe * probe) or []
        if colors:
            corners.append(colors[0][1])
    if not corners:
        return Image.new("RGBA", (size, size), (24, 24, 24, 255))
    color = tuple(sum(channel) // len(corners) for channel in zip(*corners))
    return Image.new("RGBA", (size, size), color + (255,))


def save(image: Image.Image, relative: str) -> None:
    target = ROOT / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    image.save(target, "PNG", optimize=True)
    print(f"  {relative}  {image.size[0]}×{image.size[1]}")


def main() -> None:
    source = load_source()
    print(f"源图 {SOURCE.name} {source.size[0]}×{source.size[1]}")

    print("\nAndroid 传统图标")
    for density, size in ANDROID_LEGACY.items():
        base = f"android/app/src/main/res/mipmap-{density}"
        icon = downsample(source, size)
        save(icon, f"{base}/ic_launcher.png")
        # 圆形图标：把方图裁成圆
        circle = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        mask = Image.new("L", (size * 4, size * 4), 0)
        from PIL import ImageDraw
        ImageDraw.Draw(mask).ellipse((0, 0, size * 4 - 1, size * 4 - 1), fill=255)
        mask = mask.resize((size, size), Image.LANCZOS)
        circle.paste(icon, (0, 0), mask)
        save(circle, f"{base}/ic_launcher_round.png")

    print("\nAndroid 自适应图标（前景 + 背景）")
    for density, size in ANDROID_ADAPTIVE.items():
        base = f"android/app/src/main/res/mipmap-{density}"
        save(adaptive_foreground(source, size), f"{base}/ic_launcher_foreground.png")
    # 背景纯色，所有密度共用一份
    save(
        uniform_background(source, 432),
        "android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_background.png",
    )

    print("\niOS AppIcon（无 alpha）")
    for name, size in IOS_ICONS.items():
        icon = without_alpha(downsample(source, size))
        target = ROOT / "ios/MonkeyAiChat/Images.xcassets/AppIcon.appiconset" / name
        target.parent.mkdir(parents=True, exist_ok=True)
        icon.save(target, "PNG", optimize=True)
        print(f"  {target.relative_to(ROOT)}  {size}×{size} {icon.mode}")

    print("\nHarmonyOS")
    for relative, size in HARMONY.items():
        save(downsample(source, size), relative)
    # 分层图标的背景用取色，避免与前景的圆角叠成双层
    save(
        uniform_background(source, 288),
        "harmony/entry/src/main/resources/base/media/background.png",
    )

    print("\n完成。")


if __name__ == "__main__":
    main()
