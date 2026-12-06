import {
  Binary,
  Clock3,
  Crosshair,
  Image,
  Pipette,
  QrCode,
  Regex,
  Settings,
  type LucideIcon,
} from "lucide-react";

export interface ToolRoute {
  id: string;
  path: string;
  label: string;
  subtitle: string;
  ready: boolean;
}

export const ROUTE_ICONS: Record<string, LucideIcon> = {
  "window-spy": Crosshair,
  "color-picker": Pipette,
  "icon-gen": Image,
  codec: Binary,
  regex: Regex,
  qr: QrCode,
  timestamp: Clock3,
  settings: Settings,
};

export const TOOL_ROUTES: ToolRoute[] = [
  {
    id: "window-spy",
    path: "/window-spy",
    label: "窗口探测",
    subtitle: "WinSpy++ 句柄探测、窗口树与样式消息调试",
    ready: true,
  },
  {
    id: "color-picker",
    path: "/color-picker",
    label: "屏幕取色",
    subtitle: "系统级 EyeDropper 取色 + HEX / RGB / HSL 转换",
    ready: true,
  },
  {
    id: "icon-gen",
    path: "/icon-gen",
    label: "图标生成",
    subtitle: "Windows 多尺寸 ICO 与 Linux PNG 抗锯齿图标导出",
    ready: true,
  },
  {
    id: "codec",
    path: "/codec",
    label: "编码转换",
    subtitle: "Base64 / URL / JSON / Hex / 时间戳 / JWT",
    ready: true,
  },
  {
    id: "regex",
    path: "/regex",
    label: "正则调试",
    subtitle: "实时匹配、分组、替换预览与多语言代码生成",
    ready: true,
  },
  {
    id: "qr",
    path: "/qr",
    label: "二维码",
    subtitle: "二维码生成与图片解码、PNG / SVG 导出",
    ready: true,
  },
  {
    id: "timestamp",
    path: "/timestamp",
    label: "时间戳",
    subtitle: "实时时钟、时间戳转换、农历时辰与 NTP 校时",
    ready: true,
  },
  {
    id: "settings",
    path: "/settings",
    label: "偏好设置",
    subtitle: "外观主题、窗口行为与 JadeView 运行时",
    ready: true,
  },
];
