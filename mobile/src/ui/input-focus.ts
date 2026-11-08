/** 提前声明零宽 outline，避免 Android 首次聚焦新建背景 drawable 后丢失文字内距。 */
export const INPUT_FOCUS_CLASS_NAME =
  'outline-0 outline-transparent focus:outline-0 focus:outline-transparent focus:border-transparent ios:outline-0 ios:outline-transparent ios:focus:outline-0 ios:focus:outline-transparent android:focus:border-transparent';
