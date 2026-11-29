/**
 * [INPUT]: Lucide React Native SVG components and the active theme.
 * [OUTPUT]: Shared operation icons with consistent strokes, scaling and accessibility.
 * [POS]: The only operation-icon entry point; device and model brand artwork stays separate.
 * [PROTOCOL]: Add semantic names here and import individual public Lucide modules so Metro
 *             includes only the icons used by the app. No icon fonts or custom View geometry.
 */
import React from 'react';
import { StyleSheet, View } from 'react-native';
import Archive from 'lucide-react-native/icons/archive';
import ArrowRightLeft from 'lucide-react-native/icons/arrow-right-left';
import ArrowUp from 'lucide-react-native/icons/arrow-up';
import Check from 'lucide-react-native/icons/check';
import ChevronDown from 'lucide-react-native/icons/chevron-down';
import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import ChevronUp from 'lucide-react-native/icons/chevron-up';
import Circle from 'lucide-react-native/icons/circle';
import CircleDot from 'lucide-react-native/icons/circle-dot';
import Cloud from 'lucide-react-native/icons/cloud';
import Code from 'lucide-react-native/icons/code';
import TextWrap from 'lucide-react-native/icons/text-wrap';
import Copy from 'lucide-react-native/icons/copy';
import Database from 'lucide-react-native/icons/database';
import Download from 'lucide-react-native/icons/download';
import Ellipsis from 'lucide-react-native/icons/ellipsis';
import ExternalLink from 'lucide-react-native/icons/external-link';
import Eye from 'lucide-react-native/icons/eye';
import File from 'lucide-react-native/icons/file';
import Folder from 'lucide-react-native/icons/folder';
import FolderOpen from 'lucide-react-native/icons/folder-open';
import Globe from 'lucide-react-native/icons/globe';
import GitBranch from 'lucide-react-native/icons/git-branch';
import ListChecks from 'lucide-react-native/icons/list-checks';
import Bot from 'lucide-react-native/icons/bot';
import Layers from 'lucide-react-native/icons/layers';
import Link from 'lucide-react-native/icons/link';
import ImageIcon from 'lucide-react-native/icons/image';
import Info from 'lucide-react-native/icons/info';
import List from 'lucide-react-native/icons/list';
import LogOut from 'lucide-react-native/icons/log-out';
import MessagesSquare from 'lucide-react-native/icons/messages-square';
import Network from 'lucide-react-native/icons/network';
import Palette from 'lucide-react-native/icons/palette';
import Pencil from 'lucide-react-native/icons/pencil';
import Plus from 'lucide-react-native/icons/plus';
import Pointer from 'lucide-react-native/icons/pointer';
import Puzzle from 'lucide-react-native/icons/puzzle';
import FolderKanban from 'lucide-react-native/icons/folder-kanban';
import { createLucideIcon } from 'lucide-react-native';
import RefreshCw from 'lucide-react-native/icons/refresh-cw';
import RotateCw from 'lucide-react-native/icons/rotate-cw';
import ScanQrCode from 'lucide-react-native/icons/scan-qr-code';
import Search from 'lucide-react-native/icons/search';
import Server from 'lucide-react-native/icons/server';
import Settings from 'lucide-react-native/icons/settings';
import Share from 'lucide-react-native/icons/share';
import Shield from 'lucide-react-native/icons/shield';
import Sparkles from 'lucide-react-native/icons/sparkles';
import Square from 'lucide-react-native/icons/square';
import SquarePen from 'lucide-react-native/icons/square-pen';
import MessageCirclePlus from 'lucide-react-native/icons/message-circle-plus';
import Sun from 'lucide-react-native/icons/sun';
import TriangleExclamationPoint from 'lucide-react-native/icons/triangle-exclamation-point';
import Terminal from 'lucide-react-native/icons/square-terminal';
import Trash from 'lucide-react-native/icons/trash';
import UserRound from 'lucide-react-native/icons/user-round';
import Wrench from 'lucide-react-native/icons/wrench';
import X from 'lucide-react-native/icons/x';
import { useTheme } from './ThemeProvider';

/*
  只有问号、没有外圈的问号标识。

  侧栏用它标「等你确认」，外面已经有一块实心底色：再套一个圆圈会变成
  「圆环里一个问号」，在 28pt 的徽标里两层几何挤在一起，看着像个靶子。
  Lucide 没有独立的 question-mark 图标，用它的 createLucideIcon 按同一套
  24 单位网格与描边参数自建（几何取自 circle-question-mark，去掉 circle）。
*/
const QuestionMark = createLucideIcon('question-mark', [
  ['path', { d: 'M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3', key: 'q-arc' }],
  ['path', { d: 'M12 17h.01', key: 'q-dot' }],
]);

const ICONS = {
  bot: Bot,
  'git-branch': GitBranch,
  'list-checks': ListChecks,
  archive: Archive,
  'arrow-up': ArrowUp,
  check: Check,
  'chevron-down': ChevronDown,
  'chevron-left': ChevronLeft,
  'chevron-right': ChevronRight,
  'chevron-up': ChevronUp,
  'square-terminal': Terminal,
  circle: Circle,
  cloud: Cloud,
  close: X,
  code: Code,
  'text-wrap': TextWrap,
  copy: Copy,
  database: Database,
  disc: CircleDot,
  dot: Circle,
  download: Download,
  edit: SquarePen,
  'external-link': ExternalLink,
  eye: Eye,
  file: File,
  folder: Folder,
  'folder-open': FolderOpen,
  globe: Globe,
  image: ImageIcon,
  info: Info,
  layers: Layers,
  link: Link,
  list: List,
  logout: LogOut,
  more: Ellipsis,
  'messages-square': MessagesSquare,
  'message-circle-plus': MessageCirclePlus,
  network: Network,
  palette: Palette,
  pencil: Pencil,
  plus: Plus,
  pointer: Pointer,
  puzzle: Puzzle,
  'folder-kanban': FolderKanban,
  question: QuestionMark,
  refresh: RefreshCw,
  retry: RotateCw,
  'scan-qr-code': ScanQrCode,
  search: Search,
  server: Server,
  settings: Settings,
  share: Share,
  shield: Shield,
  sparkle: Sparkles,
  stop: Square,
  sun: Sun,
  swap: ArrowRightLeft,
  trash: Trash,
  user: UserRound,
  warning: TriangleExclamationPoint,
  wrench: Wrench,
} as const;

export type IconName = keyof typeof ICONS;

export interface IconProps {
  name: IconName;
  /** Design size; follows the app's display scale. */
  size?: number;
  /** Defaults to the active theme's text color. */
  color?: string;
  /** Stroke width on Lucide's shared 24-unit grid. */
  strokeWidth?: number;
  /** Omit for decoration; adjacent controls supply their own accessible names. */
  label?: string;
  testID?: string;
}

export function Icon({
  name,
  size: designSize = 20,
  color,
  strokeWidth = 2,
  label,
  testID,
}: IconProps): React.JSX.Element {
  const theme = useTheme();
  const size = Math.max(1, Math.round(designSize * theme.scale));
  const ink = color ?? theme.color.text;
  const Artwork = ICONS[name];
  const dot = name === 'dot';
  const artworkSize = dot ? Math.max(3, Math.round(size * 0.24)) : size;
  const accessibility =
    label === undefined
      ? {}
      : {
          accessible: true,
          accessibilityRole: 'image' as const,
          accessibilityLabel: label,
        };

  return (
    <View
      testID={testID ?? `icon-${name}`}
      pointerEvents="none"
      style={[styles.box, { width: size, height: size }]}
      {...accessibility}
    >
      <Artwork
        size={artworkSize}
        color={ink}
        strokeWidth={dot ? 0 : strokeWidth}
        fill={dot || name === 'stop' ? ink : 'none'}
        accessible={false}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  box: { alignItems: 'center', justifyContent: 'center' },
});

export default Icon;
