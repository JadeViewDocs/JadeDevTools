import * as QRCode from "qrcode";
import jsQR from "jsqr";

/** 纠错级别：L 7% / M 15% / Q 25% / H 30% 的面积可被遮挡后仍可识别 */
export const QR_EC_LEVELS = ["L", "M", "Q", "H"] as const;
export type QrEcLevel = (typeof QR_EC_LEVELS)[number];

/** 美化：模块形状（菱形等点状变体实测无法稳定识别，不做进可选项） */
export const QR_MODULE_SHAPES = [
  { value: "square", label: "方形" },
  { value: "rounded", label: "圆角" },
  { value: "dots", label: "圆点" },
  { value: "hbar", label: "横线" },
  { value: "vbar", label: "竖线" },
  { value: "tile", label: "圆角块" },
] as const;
export type QrModuleShape = (typeof QR_MODULE_SHAPES)[number]["value"];

/** 美化：定位点外框 */
export const QR_EYE_FRAMES = [
  { value: "square", label: "方形" },
  { value: "rounded", label: "圆角" },
  { value: "circle", label: "圆形" },
] as const;
export type QrEyeFrame = (typeof QR_EYE_FRAMES)[number]["value"];

/** 美化：定位点内点（加号/菱形会让对角方向的 1:1:3:1:1 变形，实测扫不出，不做） */
export const QR_EYE_DOTS = [
  { value: "square", label: "方形" },
  { value: "rounded", label: "圆角" },
  { value: "circle", label: "圆形" },
] as const;
export type QrEyeDot = (typeof QR_EYE_DOTS)[number]["value"];

/** 美化：辅助标记（版本 2 起出现的对齐图案） */
export const QR_ALIGN_STYLES = [
  { value: "module", label: "跟随模块" },
  { value: "square", label: "方形" },
  { value: "rounded", label: "圆角" },
  { value: "circle", label: "圆形" },
] as const;
export type QrAlignStyle = (typeof QR_ALIGN_STYLES)[number]["value"];

/** 美化：前景渐变方式 */
export const QR_GRADIENT_KINDS = [
  { value: "none", label: "无" },
  { value: "linear", label: "线性" },
  { value: "radial", label: "径向" },
] as const;
export type QrGradientKind = (typeof QR_GRADIENT_KINDS)[number]["value"];

export interface QrGenerateOptions {
  level: QrEcLevel;
  /** 输出图片的目标边长（px） */
  size: number;
  /** 四周静区宽度（模块数） */
  margin: number;
  dark: string;
  light: string;
  shape: QrModuleShape;
  eyeFrame: QrEyeFrame;
  eyeDot: QrEyeDot;
  /** 辅助标记样式；module = 跟随模块形状，不做特殊绘制 */
  align: QrAlignStyle;
  /** 前景渐变；none 时只用 dark 单色 */
  gradient: QrGradientKind;
  /** 渐变终点色，仅 gradient !== "none" 时参与渲染 */
  gradientTo: string;
  /** 透明背景：不铺底色，导出的 PNG 带 alpha 通道 */
  transparent: boolean;
}

export interface QrMeta {
  version: number;
  /** 符号边长（模块数） */
  modules: number;
  bytes: number;
}

export interface QrBuild {
  meta: QrMeta;
  png: Promise<string>;
  svg: Promise<string>;
}

/**
 * 同步做容量校验与元数据提取，异步产出 PNG / SVG。
 * 让输入错误能立刻反馈，而不必等图片渲染完成。
 *
 * 图片由本文件自绘：qrcode 自带的渲染器只能画方形模块 + 纯色前景，
 * 圆角 / 圆点 / 定位角 / 渐变都得自己拼路径。
 */
export function buildQr(text: string, options: QrGenerateOptions): QrBuild {
  const bytes = new TextEncoder().encode(text).length;
  let created: QRCode.QRCode;
  try {
    created = QRCode.create(text, { errorCorrectionLevel: options.level });
  } catch (error) {
    throw new Error(`内容无法编码为二维码（可能超出容量）：${(error as Error).message || "未知错误"}`);
  }
  const modules = created.modules;
  return {
    meta: { version: created.version, modules: modules.size, bytes },
    png: Promise.resolve().then(() => renderQrPng(modules, options)),
    svg: Promise.resolve().then(() => renderQrSvg(modules, options)),
  };
}

/** 定位角固定占 7×7 模块，这块由定位点路径单独绘制，模块层要跳过 */
const FINDER_MODULES = 7;

const round = (value: number): string => String(Math.round(value * 1000) / 1000);

/** 属性值来自可编辑的十六进制/持久化数据，写进 SVG 前统一转义 */
function attr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function rectSub(x: number, y: number, width: number, height: number): string {
  return `M${round(x)} ${round(y)}h${round(width)}v${round(height)}h${round(-width)}Z`;
}

function roundedRectSub(x: number, y: number, width: number, height: number, radius: number): string {
  const r = Math.min(radius, width / 2, height / 2);
  const right = x + width;
  const bottom = y + height;
  return [
    `M${round(x + r)} ${round(y)}`,
    `H${round(right - r)}`,
    `A${round(r)} ${round(r)} 0 0 1 ${round(right)} ${round(y + r)}`,
    `V${round(bottom - r)}`,
    `A${round(r)} ${round(r)} 0 0 1 ${round(right - r)} ${round(bottom)}`,
    `H${round(x + r)}`,
    `A${round(r)} ${round(r)} 0 0 1 ${round(x)} ${round(bottom - r)}`,
    `V${round(y + r)}`,
    `A${round(r)} ${round(r)} 0 0 1 ${round(x + r)} ${round(y)}`,
    "Z",
  ].join("");
}

function circleSub(cx: number, cy: number, radius: number): string {
  return `M${round(cx - radius)} ${round(cy)}a${round(radius)} ${round(radius)} 0 1 0 ${round(radius * 2)} 0a${round(radius)} ${round(radius)} 0 1 0 ${round(-radius * 2)} 0Z`;
}

/** 圆角模块：只磨圆朝外的角，和相邻模块拼接后是连续笔画，而不是一颗颗独立棋子 */
function roundedCellSub(
  x: number,
  y: number,
  size: number,
  corners: { tl: number; tr: number; br: number; bl: number },
): string {
  const { tl, tr, br, bl } = corners;
  const right = x + size;
  const bottom = y + size;
  const parts = [`M${round(x + tl)} ${round(y)}`, `H${round(right - tr)}`];
  if (tr) parts.push(`A${round(tr)} ${round(tr)} 0 0 1 ${round(right)} ${round(y + tr)}`);
  parts.push(`V${round(bottom - br)}`);
  if (br) parts.push(`A${round(br)} ${round(br)} 0 0 1 ${round(right - br)} ${round(bottom)}`);
  parts.push(`H${round(x + bl)}`);
  if (bl) parts.push(`A${round(bl)} ${round(bl)} 0 0 1 ${round(x)} ${round(bottom - bl)}`);
  parts.push(`V${round(y + tl)}`);
  if (tl) parts.push(`A${round(tl)} ${round(tl)} 0 0 1 ${round(x + tl)} ${round(y)}`);
  parts.push("Z");
  return parts.join("");
}

function inFinder(row: number, col: number, count: number): boolean {
  const far = count - FINDER_MODULES;
  return (
    (row < FINDER_MODULES && col < FINDER_MODULES) ||
    (row < FINDER_MODULES && col >= far) ||
    (row >= far && col < FINDER_MODULES)
  );
}

/** 一个模块占的像素；margin 按模块数算，和 qrcode 包的语义保持一致 */
function cellSize(count: number, options: QrGenerateOptions): number {
  return options.size / (count + options.margin * 2);
}

/** 辅助标记占 5×5 模块，中心行列按版本推算（版本 2 起才有） */
const ALIGN_MODULES = 5;

function alignmentCoords(version: number): number[] {
  if (version === 1) return [];
  const size = version * 4 + 17;
  const count = Math.floor(version / 7) + 2;
  const interval = size === 145 ? 26 : Math.ceil((size - 13) / (2 * count - 2)) * 2;
  const coords = [size - 7];
  for (let index = 1; index < count - 1; index += 1) coords[index] = coords[index - 1] - interval;
  coords.push(6);
  return coords.reverse();
}

function alignmentCenters(version: number): Array<[number, number]> {
  const coords = alignmentCoords(version);
  const centers: Array<[number, number]> = [];
  const last = coords.length - 1;
  for (let rowIndex = 0; rowIndex < coords.length; rowIndex += 1) {
    for (let colIndex = 0; colIndex < coords.length; colIndex += 1) {
      // 三个角被定位点占用，没有辅助标记
      if (
        (rowIndex === 0 && colIndex === 0) ||
        (rowIndex === 0 && colIndex === last) ||
        (rowIndex === last && colIndex === 0)
      ) {
        continue;
      }
      centers.push([coords[rowIndex], coords[colIndex]]);
    }
  }
  return centers;
}

function buildModulesPath(modules: QRCode.BitMatrix, options: QrGenerateOptions, blocked: Uint8Array): string {
  const count = modules.size;
  const cell = cellSize(count, options);
  const origin = options.margin * cell;
  const radius = cell / 2;
  const isDark = (row: number, col: number): boolean =>
    row >= 0 && row < count && col >= 0 && col < count && modules.get(row, col) === 1;
  const drawable = (row: number, col: number): boolean =>
    row >= 0 && row < count && col >= 0 && col < count && isDark(row, col) && !blocked[row * count + col];
  const paths: string[] = [];

  // 横线 / 竖线：把相邻的暗模块并成一整条，端头做成胶囊圆角，避免一颗颗断开的棋子
  if (options.shape === "hbar" || options.shape === "vbar") {
    const horizontal = options.shape === "hbar";
    const thickness = cell * 0.62;
    for (let line = 0; line < count; line += 1) {
      let start = -1;
      for (let index = 0; index <= count; index += 1) {
        const on = index < count && drawable(horizontal ? line : index, horizontal ? index : line);
        if (on && start < 0) start = index;
        if (!on && start >= 0) {
          const length = index - start;
          if (horizontal) {
            const x = origin + start * cell;
            const y = origin + line * cell + (cell - thickness) / 2;
            paths.push(roundedRectSub(x, y, length * cell, thickness, thickness / 2));
          } else {
            const x = origin + line * cell + (cell - thickness) / 2;
            const y = origin + start * cell;
            paths.push(roundedRectSub(x, y, thickness, length * cell, thickness / 2));
          }
          start = -1;
        }
      }
    }
    return paths.join("");
  }

  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (!drawable(row, col)) continue;
      const x = origin + col * cell;
      const y = origin + row * cell;
      if (options.shape === "dots") {
        paths.push(circleSub(x + radius, y + radius, radius * 0.92));
      } else if (options.shape === "tile") {
        const tileRadius = cell * 0.3;
        paths.push(roundedCellSub(x, y, cell, { tl: tileRadius, tr: tileRadius, br: tileRadius, bl: tileRadius }));
      } else if (options.shape === "rounded") {
        paths.push(
          roundedCellSub(x, y, cell, {
            tl: isDark(row, col - 1) || isDark(row - 1, col) ? 0 : radius,
            tr: isDark(row, col + 1) || isDark(row - 1, col) ? 0 : radius,
            br: isDark(row, col + 1) || isDark(row + 1, col) ? 0 : radius,
            bl: isDark(row, col - 1) || isDark(row + 1, col) ? 0 : radius,
          }),
        );
      } else {
        paths.push(rectSub(x, y, cell, cell));
      }
    }
  }

  return paths.join("");
}

/** 定位点外框：外圈挖空，靠 evenodd 填充规则留出中间的白环 */
function eyeFrameSub(style: QrEyeFrame, x: number, y: number, unit: number): string {
  const size = unit * FINDER_MODULES;
  if (style === "circle") {
    const cx = x + size / 2;
    const cy = y + size / 2;
    return circleSub(cx, cy, size / 2) + circleSub(cx, cy, size / 2 - unit);
  }
  if (style === "rounded") {
    return (
      roundedRectSub(x, y, size, size, unit * 1.9) +
      roundedRectSub(x + unit, y + unit, size - unit * 2, size - unit * 2, unit * 1.15)
    );
  }
  return rectSub(x, y, size, size) + rectSub(x + unit, y + unit, size - unit * 2, size - unit * 2);
}

/** 定位点内点：横向/纵向穿过中心都要保持 3 格宽，扫码器才认得出 1:1:3:1:1 */
function eyeDotSub(style: QrEyeDot, x: number, y: number, unit: number): string {
  const cx = x + unit * 3.5;
  const cy = y + unit * 3.5;
  const half = unit * 1.5;
  if (style === "circle") return circleSub(cx, cy, half);
  if (style === "rounded") return roundedRectSub(cx - half, cy - half, half * 2, half * 2, unit * 0.8);
  return rectSub(cx - half, cy - half, half * 2, half * 2);
}

function alignFrameSub(style: QrAlignStyle, x: number, y: number, unit: number): string {
  const size = unit * ALIGN_MODULES;
  if (style === "circle") {
    const cx = x + size / 2;
    const cy = y + size / 2;
    return circleSub(cx, cy, size / 2) + circleSub(cx, cy, size / 2 - unit);
  }
  if (style === "rounded") {
    return (
      roundedRectSub(x, y, size, size, unit * 1.4) +
      roundedRectSub(x + unit, y + unit, size - unit * 2, size - unit * 2, unit * 0.85)
    );
  }
  return rectSub(x, y, size, size) + rectSub(x + unit, y + unit, size - unit * 2, size - unit * 2);
}

function alignDotSub(style: QrAlignStyle, x: number, y: number, unit: number): string {
  const cx = x + unit * 2.5;
  const cy = y + unit * 2.5;
  if (style === "circle") return circleSub(cx, cy, unit * 0.5);
  if (style === "rounded") return roundedRectSub(cx - unit * 0.5, cy - unit * 0.5, unit, unit, unit * 0.3);
  return rectSub(cx - unit * 0.5, cy - unit * 0.5, unit, unit);
}

interface QrPaths {
  /** 数据模块 */
  modules: string;
  /** 定位点外框 + 辅助标记外框（evenodd） */
  rings: string;
  /** 定位点内点 + 辅助标记中心（普通填充） */
  dots: string;
}

function buildPaths(modules: QRCode.BitMatrix, options: QrGenerateOptions): QrPaths {
  const count = modules.size;
  const cell = cellSize(count, options);
  const origin = options.margin * cell;
  const version = (count - 17) / 4;
  const centers: Array<[number, number]> = options.align === "module" ? [] : alignmentCenters(version);

  // 定位点 / 辅助标记区域由专用路径绘制，模块层跳过，避免叠色和重复
  const blocked = new Uint8Array(count * count);
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (inFinder(row, col, count)) blocked[row * count + col] = 1;
    }
  }
  for (const [centerRow, centerCol] of centers) {
    for (let row = centerRow - 2; row <= centerRow + 2; row += 1) {
      for (let col = centerCol - 2; col <= centerCol + 2; col += 1) {
        if (row >= 0 && row < count && col >= 0 && col < count) blocked[row * count + col] = 1;
      }
    }
  }

  const far = (count - FINDER_MODULES) * cell;
  const eyeOrigins: Array<[number, number]> = [
    [origin, origin],
    [origin + far, origin],
    [origin, origin + far],
  ];
  const rings =
    eyeOrigins.map(([x, y]) => eyeFrameSub(options.eyeFrame, x, y, cell)).join("") +
    centers
      .map(([row, col]) => alignFrameSub(options.align, origin + (col - 2) * cell, origin + (row - 2) * cell, cell))
      .join("");
  const dots =
    eyeOrigins.map(([x, y]) => eyeDotSub(options.eyeDot, x, y, cell)).join("") +
    centers
      .map(([row, col]) => alignDotSub(options.align, origin + (col - 2) * cell, origin + (row - 2) * cell, cell))
      .join("");

  return { modules: buildModulesPath(modules, options, blocked), rings, dots };
}

function svgGradient(options: QrGenerateOptions): string {
  const size = options.size;
  const stops = `<stop offset="0" stop-color="${attr(options.dark)}"/><stop offset="1" stop-color="${attr(options.gradientTo)}"/>`;
  if (options.gradient === "radial") {
    return `<radialGradient id="qr-fg" gradientUnits="userSpaceOnUse" cx="${round(size / 2)}" cy="${round(size / 2)}" r="${round(size * 0.62)}">${stops}</radialGradient>`;
  }
  return `<linearGradient id="qr-fg" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="${round(size)}" y2="${round(size)}">${stops}</linearGradient>`;
}

function renderQrSvg(modules: QRCode.BitMatrix, options: QrGenerateOptions): string {
  const size = options.size;
  const gradient = options.gradient === "none" ? "" : `<defs>${svgGradient(options)}</defs>`;
  const background = options.transparent
    ? ""
    : `<rect width="${round(size)}" height="${round(size)}" fill="${attr(options.light)}"/>`;
  const fill = options.gradient === "none" ? attr(options.dark) : "url(#qr-fg)";
  const paths = buildPaths(modules, options);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${round(size)}" height="${round(size)}" viewBox="0 0 ${round(size)} ${round(size)}">` +
    gradient +
    background +
    `<path d="${paths.modules}" fill="${fill}"/>` +
    `<path d="${paths.rings}" fill="${fill}" fill-rule="evenodd"/>` +
    `<path d="${paths.dots}" fill="${fill}"/>` +
    `</svg>`
  );
}

function canvasGradient(context: CanvasRenderingContext2D, options: QrGenerateOptions): CanvasGradient {
  const size = options.size;
  const gradient =
    options.gradient === "radial"
      ? context.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size * 0.62)
      : context.createLinearGradient(0, 0, size, size);
  gradient.addColorStop(0, options.dark);
  gradient.addColorStop(1, options.gradientTo);
  return gradient;
}

function renderQrPng(modules: QRCode.BitMatrix, options: QrGenerateOptions): string {
  const canvas = document.createElement("canvas");
  canvas.width = options.size;
  canvas.height = options.size;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("无法创建画布上下文");

  if (!options.transparent) {
    context.fillStyle = options.light;
    context.fillRect(0, 0, options.size, options.size);
  }
  context.fillStyle = options.gradient === "none" ? options.dark : canvasGradient(context, options);
  // 模块合并成路径一次填充，避免逐块绘制出现抗锯齿缝隙
  const paths = buildPaths(modules, options);
  context.fill(new Path2D(paths.modules));
  context.fill(new Path2D(paths.rings), "evenodd");
  context.fill(new Path2D(paths.dots));
  return canvas.toDataURL("image/png");
}

export interface QrDecodeResult {
  text: string;
  version: number;
  /** 实际参与识别的画布尺寸 */
  width: number;
  height: number;
}

/** jsQR 是逐像素扫描，超大图先等比缩小，避免卡住 GUI 线程 */
const MAX_DECODE_EDGE = 1100;
/** 原尺寸扫不出时依次降到的边长：美化后的码点在小尺度上二值化反而更稳定 */
const RETRY_DECODE_EDGES = [280, 240, 200] as const;

export async function decodeQrImage(dataUrl: string): Promise<QrDecodeResult | null> {
  const image = await loadImage(dataUrl);
  const sourceWidth = image.naturalWidth;
  const sourceHeight = image.naturalHeight;
  if (!sourceWidth || !sourceHeight) throw new Error("图片尺寸无效");

  const sourceEdge = Math.max(sourceWidth, sourceHeight);
  const first = scanImage(image, MAX_DECODE_EDGE);
  if (first) return first;
  // 圆点、线条等美化模块在不同像素密度下边缘抗锯齿差异很大，固定再压几档重试
  for (const edge of RETRY_DECODE_EDGES) {
    if (sourceEdge <= edge) continue;
    const retry = scanImage(image, edge);
    if (retry) return retry;
  }
  return null;
}

function scanImage(image: HTMLImageElement, maxEdge: number): QrDecodeResult | null {
  const scale = Math.min(1, maxEdge / Math.max(image.naturalWidth, image.naturalHeight));
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("无法创建画布上下文");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, width, height);
  const pixels = context.getImageData(0, 0, width, height);
  // attemptBoth 会先扫正色、没有再扫反色；jsQR 1.4 的 "onlyInvert" 分支不生成反色位图，会直接抛错
  const found = jsQR(pixels.data, width, height, { inversionAttempts: "attemptBoth" });
  return found ? { text: found.data, version: found.version, width, height } : null;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("图片加载失败或格式不受支持"));
    image.src = src;
  });
}

export function dataUrlFromBase64(mime: string, base64: string): string {
  return `data:${mime || "application/octet-stream"};base64,${base64}`;
}

/** SVG 是文本，写文件前要按 UTF-8 转 base64（不能直接 btoa 中文） */
export function utf8ToBase64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.readAsDataURL(blob);
  });
}

export type QrContentKind = "wifi" | "url" | "email" | "phone" | "json" | "text";

export interface QrContentInfo {
  kind: QrContentKind;
  label: string;
}

/** 给解码结果标一个内容类型，方便一眼看出是网址/WiFi/邮箱还是普通文本 */
export function inspectQrContent(value: string): QrContentInfo {
  const text = value.trim();
  if (/^WIFI:/i.test(text)) return { kind: "wifi", label: "WiFi 配置" };
  if (/^(https?|ftp):\/\//i.test(text)) return { kind: "url", label: "网址" };
  if (/^mailto:/i.test(text) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return { kind: "email", label: "邮箱" };
  // 无协议域名（如 jade.run）也算网址，放在邮箱之后避免误判
  if (/^(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[/:?#].*)?$/i.test(text)) return { kind: "url", label: "网址" };
  if (/^tel:/i.test(text) || /^\+?[\d][\d\s-]{6,}$/.test(text)) return { kind: "phone", label: "电话号码" };
  try {
    JSON.parse(text);
    return { kind: "json", label: "JSON" };
  } catch {
    return { kind: "text", label: "文本" };
  }
}

export const QR_SAMPLES: ReadonlyArray<{ label: string; value: string }> = [
  { label: "网址", value: "https://jade.run/" },
  { label: "WiFi", value: "WIFI:T:WPA;S:JadeGuest;P:12345678;;" },
  { label: "邮箱", value: "mailto:hello@example.com?subject=你好" },
  { label: "文本", value: "JadeDevTools · 二维码生成与解码" },
];
