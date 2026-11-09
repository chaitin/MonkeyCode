/**
 * 页头背景模糊节点的本仓副本（改自 @react-native-oh-tpl/blur 4.4.0）。
 *
 * [INPUT]: RNOH 的 NativeNodeApi 与 ArkUI 的 blur style 枚举。
 * [OUTPUT]: BlurViewNode，把 RN 侧 BlurView 的模糊参数落到 ArkUI 节点上。
 * [POS]: 鸿蒙页头磨砂效果的实际实现；rnoh_blur 库的源。
 * [PROTOCOL]:
 *   1. **为什么复制而不是改 node_modules**：har 是 ohpm 的安装产物，
 *      `ohpm install` 会整个覆盖；CMakeLists 指向本目录就绕开了覆盖。
 *   2. **与上游的差异只有一处**：原版调 NODE_FOREGROUND_BLUR_STYLE（组件内容模糊），
 *      模糊的是节点自己的内容，而 BlurView 是空 Stack，背后什么都糊不到，
 *      页头就表现为一块实心色（真机实测：滚动前后状态栏区域像素完全不变）。
 *      改成 NODE_BACKGROUND_BLUR_STYLE 才采样节点背后的列表。
 *   3. 升级 @react-native-oh-tpl/blur 时，先 diff 上游 har 的 cpp 目录与本目录，
 *      确认上游没修这个问题，再决定删掉本目录换回上游，还是重新同步副本。
 *   4. 命名空间与类名（BlurViewNode / BlurPackage）保持与上游一致：
 *      PackageProvider.cpp 直接引用它们，改名要同步改那边。
 */

#include "BlurViewNode.h"
#include "RNOH/arkui/NativeNodeApi.h"
#include <cmath>
#include <cstdint>

namespace rnoh {
BlurViewNode::BlurViewNode() : ArkUINode(NativeNodeApi::getInstance()->createNode(ArkUI_NodeType::ARKUI_NODE_STACK)) {}

BlurViewNode &BlurViewNode::setBlurtype(facebook::react::BlurViewBlurType const &blurType, const int &blurAmount) {
    static int32_t style = ARKUI_BLUR_STYLE_THIN;
    static int32_t mode = ARKUI_COLOR_MODE_DARK;
    switch (blurType) {
    case facebook::react::BlurViewBlurType::dark:
        style = ARKUI_BLUR_STYLE_BACKGROUND_THICK;
        mode = ARKUI_COLOR_MODE_DARK;
        break;
    case facebook::react::BlurViewBlurType::light:
        style = ARKUI_BLUR_STYLE_COMPONENT_THIN;
        mode = ARKUI_COLOR_MODE_LIGHT;
        break;
    case facebook::react::BlurViewBlurType::thickMaterialDark:
        style = ARKUI_BLUR_STYLE_THICK;
        mode = ARKUI_COLOR_MODE_DARK;
        break;
    case facebook::react::BlurViewBlurType::thickMaterialLight:
        style = ARKUI_BLUR_STYLE_THICK;
        mode = ARKUI_COLOR_MODE_LIGHT;
        break;
    case facebook::react::BlurViewBlurType::thinMaterialLight:
        style = ARKUI_BLUR_STYLE_THIN;
        mode = ARKUI_COLOR_MODE_LIGHT;
        break;
    case facebook::react::BlurViewBlurType::thinMaterialDark:
        style = ARKUI_BLUR_STYLE_THIN;
        mode = ARKUI_COLOR_MODE_DARK;
        break;
    case facebook::react::BlurViewBlurType::xlight:
        style = ARKUI_BLUR_STYLE_COMPONENT_THICK;
        mode = ARKUI_COLOR_MODE_LIGHT;
        break;
    case facebook::react::BlurViewBlurType::extraDark:
        style = ARKUI_BLUR_STYLE_COMPONENT_THICK;
        mode = ARKUI_COLOR_MODE_DARK;
        break;
    case facebook::react::BlurViewBlurType::regular:
        style = ARKUI_BLUR_STYLE_REGULAR;
        mode = ARKUI_COLOR_MODE_SYSTEM;
        break;
    case facebook::react::BlurViewBlurType::ultraThinMaterialDark:
        style = ARKUI_BLUR_STYLE_COMPONENT_ULTRA_THIN;
        mode = ARKUI_COLOR_MODE_DARK;
        break;
    case facebook::react::BlurViewBlurType::ultraThinMaterialLight:
        style = ARKUI_BLUR_STYLE_COMPONENT_ULTRA_THIN;
        mode = ARKUI_COLOR_MODE_LIGHT;
        break;
    case facebook::react::BlurViewBlurType::chromeMaterialDark:
        style = ARKUI_BLUR_STYLE_COMPONENT_ULTRA_THICK;
        mode = ARKUI_COLOR_MODE_DARK;
        break;
    case facebook::react::BlurViewBlurType::materialDark:
        style = ARKUI_BLUR_STYLE_COMPONENT_REGULAR;
        mode = ARKUI_COLOR_MODE_DARK;
        break;
    case facebook::react::BlurViewBlurType::materialLight:
        style = ARKUI_BLUR_STYLE_COMPONENT_REGULAR;
        mode = ARKUI_COLOR_MODE_LIGHT;
        break;
    case facebook::react::BlurViewBlurType::chromeMaterialLight:
        style = ARKUI_BLUR_STYLE_COMPONENT_ULTRA_THICK;
        mode = ARKUI_COLOR_MODE_LIGHT;
        break;
    case facebook::react::BlurViewBlurType::prominent:
        style = ARKUI_BLUR_STYLE_THICK;
        mode = ARKUI_COLOR_MODE_SYSTEM;
        break;
    case facebook::react::BlurViewBlurType::chromeMaterial:
        style = ARKUI_BLUR_STYLE_COMPONENT_ULTRA_THICK;
        mode = ARKUI_COLOR_MODE_SYSTEM;
        break;
    case facebook::react::BlurViewBlurType::material:
        style = ARKUI_BLUR_STYLE_COMPONENT_REGULAR;
        mode = ARKUI_COLOR_MODE_SYSTEM;
        break;
    case facebook::react::BlurViewBlurType::thickMaterial:
        style = ARKUI_BLUR_STYLE_COMPONENT_THICK;
        mode = ARKUI_COLOR_MODE_SYSTEM;
        break;
    case facebook::react::BlurViewBlurType::thinMaterial:
        style = ARKUI_BLUR_STYLE_COMPONENT_THIN;
        mode = ARKUI_COLOR_MODE_SYSTEM;
        break;
    case facebook::react::BlurViewBlurType::ultraThinMaterial:
        style = ARKUI_BLUR_STYLE_COMPONENT_ULTRA_THIN;
        mode = ARKUI_COLOR_MODE_SYSTEM;
        break;
    default:
        style = ARKUI_BLUR_STYLE_THIN;
        mode = ARKUI_COLOR_MODE_DARK;
        break;
    }

    DLOG(INFO) << "[BlurViewNode] style: " << std::int32_t(style);
    DLOG(INFO) << "[BlurViewNode] mode: " << std::int32_t(mode);
    DLOG(INFO) << "[BlurViewNode] blurAmount: " << float(blurAmount) / 100;
    ArkUI_NumberValue BlurVal[] = {
        {.i32 = style}, {.i32 = mode}, {.i32 = ARKUI_ADAPTIVE_COLOR_DEFAULT}, {.f32 = float(blurAmount) / 100},
        {.f32 = 0},     {.f32 = 0}};
    ArkUI_AttributeItem BlurItem = {.value = BlurVal, .size = sizeof(BlurVal) / sizeof(ArkUI_NumberValue)};
    /*
      本仓改动（相对 @react-native-oh-tpl/blur 4.4.0 原版）：
      原版用 NODE_FOREGROUND_BLUR_STYLE（组件内容模糊），模糊的是节点**自己**的内容；
      BlurView 节点是个空 Stack，所以背后的一切都糊不到，页头看起来是一块实心色。
      改成 NODE_BACKGROUND_BLUR_STYLE（背景材质模糊），才真正采样节点背后的内容，
      「磨砂玻璃看穿列表」和安卓/系统设置一致。
    */
    maybeThrow(NativeNodeApi::getInstance()->setAttribute(m_nodeHandle, NODE_BACKGROUND_BLUR_STYLE, &BlurItem));
    return *this;
}
} // namespace rnoh
