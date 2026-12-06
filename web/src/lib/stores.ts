import { defineStore } from "./persist";
import type { CodeLanguage } from "./regex";
import type {
  QrAlignStyle,
  QrEcLevel,
  QrEyeDot,
  QrEyeFrame,
  QrGradientKind,
  QrModuleShape,
} from "./qrcode";

/** 窗口探测页的「探测与视图选项」 */
export type SpyPanelPrefs = {
  /** 拖动探测时隐藏主窗口，避免自己挡住目标 */
  hideSelf: boolean;
  /** 命中测试跳过本进程的窗口 */
  ignoreSelf: boolean;
  /** 窗口树是否枚举隐藏窗口 */
  includeHidden: boolean;
  /** 句柄优先显示十六进制 */
  preferHex: boolean;
  /** 左右面板交换 */
  swappedLayout: boolean;
  /** 窗口树面板宽度（px） */
  treeWidth: number;
};

/** 默认值：隐藏自身 ✅ / 忽略自身 ✅ / 包含隐藏 ☐ / HEX ☐ / 交换面板 ☐ */
export const spyPanelPrefs = defineStore<SpyPanelPrefs>("spy.panel", {
  hideSelf: true,
  ignoreSelf: true,
  includeHidden: false,
  preferHex: false,
  swappedLayout: false,
  treeWidth: 380,
});

/** 取色历史（最近 16 个） */
export type ColorHistory = {
  colors: string[];
};

export const colorHistoryStore = defineStore<ColorHistory>("color.history", { colors: [] });

/** 正则调试工作区：表达式、文本、替换模板和代码语言跨会话保留 */
export type RegexWorkspace = {
  pattern: string;
  flags: string;
  text: string;
  replacement: string;
  language: CodeLanguage;
};

export const regexWorkspaceStore = defineStore<RegexWorkspace>("regex.workspace", {
  pattern: "",
  flags: "g",
  text: "",
  replacement: "",
  language: "javascript",
});

/** 二维码工作区：内容、生成参数与美化样式跨会话保留 */
export type QrWorkspace = {
  text: string;
  level: QrEcLevel;
  size: number;
  margin: number;
  dark: string;
  light: string;
  shape: QrModuleShape;
  eyeFrame: QrEyeFrame;
  eyeDot: QrEyeDot;
  align: QrAlignStyle;
  gradient: QrGradientKind;
  gradientTo: string;
  transparent: boolean;
};

export const qrWorkspaceStore = defineStore<QrWorkspace>("qr.workspace", {
  text: "https://jade.run/",
  level: "M",
  size: 256,
  margin: 4,
  dark: "#111827",
  light: "#ffffff",
  shape: "square",
  eyeFrame: "square",
  eyeDot: "square",
  align: "module",
  gradient: "none",
  gradientTo: "#6366f1",
  transparent: false,
});

/** 时间戳工具：输入值、单位、NTP 服务器跨会话保留 */
export type TimestampWorkspace = {
  input: string;
  unit: "auto" | "s" | "ms";
  precision: number;
  ntpServer: string;
};

export const timestampWorkspaceStore = defineStore<TimestampWorkspace>("timestamp.workspace", {
  input: "",
  unit: "auto",
  precision: 3,
  ntpServer: "",
});
