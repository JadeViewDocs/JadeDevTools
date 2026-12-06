export const WINDOWS_ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256] as const;
export const DEFAULT_WINDOWS_SIZES = [16, 24, 32, 48, 64, 128, 256] as const;
export const LINUX_PNG_SIZES = [16, 24, 32, 48, 64, 96, 128, 256, 512] as const;
export const ALL_ICON_SIZES = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256, 512] as const;

export interface IconRenderOptions {
  /** 0..50 (%) */
  radiusPct: number;
  /** 0..24 (%) */
  paddingPct: number;
  fit: "contain" | "cover";
  bgMode: "transparent" | "solid";
  bgColor: string;
  progressiveAA: boolean;
}

export interface RenderedIcon {
  size: number;
  dataUrl: string;
  pngBytes: Uint8Array;
}

const MASTER_SIZE = 1024;

function drawRoundedRectPath(ctx: CanvasRenderingContext2D, size: number, radiusPx: number) {
  const r = Math.max(0, Math.min(size / 2, radiusPx));
  ctx.beginPath();
  if (r <= 0.5) {
    ctx.rect(0, 0, size, size);
  } else {
    ctx.roundRect(0, 0, size, size, r);
  }
  ctx.closePath();
}

/**
 * 在 1024x1024 超采样画布上绘制源图，使圆角裁剪和边缘达到超采样抗锯齿效果。
 */
export function renderMasterCanvas(
  source: HTMLImageElement,
  opts: IconRenderOptions,
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = MASTER_SIZE;
  canvas.height = MASTER_SIZE;
  const ctx = canvas.getContext("2d", { alpha: true });
  if (!ctx) throw new Error("无法创建 2D Canvas 上下文");

  ctx.clearRect(0, 0, MASTER_SIZE, MASTER_SIZE);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  const radiusPx = (MASTER_SIZE * Math.max(0, Math.min(50, opts.radiusPct))) / 100;
  ctx.save();
  drawRoundedRectPath(ctx, MASTER_SIZE, radiusPx);
  ctx.clip();

  if (opts.bgMode === "solid") {
    ctx.fillStyle = opts.bgColor;
    ctx.fillRect(0, 0, MASTER_SIZE, MASTER_SIZE);
  }

  const pad = (MASTER_SIZE * Math.max(0, Math.min(24, opts.paddingPct))) / 100;
  const box = MASTER_SIZE - pad * 2;
  const sw = source.naturalWidth || source.width || MASTER_SIZE;
  const sh = source.naturalHeight || source.height || MASTER_SIZE;
  const scale = opts.fit === "cover" ? Math.max(box / sw, box / sh) : Math.min(box / sw, box / sh);
  const dw = sw * scale;
  const dh = sh * scale;
  const dx = pad + (box - dw) / 2;
  const dy = pad + (box - dh) / 2;

  ctx.drawImage(source, dx, dy, dw, dh);
  ctx.restore();
  return canvas;
}

/**
 * 渐进式 2x 降采样（Mipmap step-down）：避免从 1024px 一步缩到 16px/24px/32px 时产生锯齿与摩尔纹。
 */
export function downsampleCanvas(master: HTMLCanvasElement, targetSize: number, progressiveAA: boolean): HTMLCanvasElement {
  if (targetSize === master.width && targetSize === master.height) {
    return master;
  }

  let current: HTMLCanvasElement = master;
  if (progressiveAA) {
    let curSize = master.width;
    while (curSize / 2 >= targetSize * 1.15) {
      const nextSize = Math.max(targetSize, Math.round(curSize / 2));
      const step = document.createElement("canvas");
      step.width = nextSize;
      step.height = nextSize;
      const sctx = step.getContext("2d", { alpha: true })!;
      sctx.imageSmoothingEnabled = true;
      sctx.imageSmoothingQuality = "high";
      sctx.drawImage(current, 0, 0, nextSize, nextSize);
      current = step;
      curSize = nextSize;
    }
  }

  if (current.width === targetSize) {
    return current;
  }

  const out = document.createElement("canvas");
  out.width = targetSize;
  out.height = targetSize;
  const ctx = out.getContext("2d", { alpha: true })!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(current, 0, 0, targetSize, targetSize);
  return out;
}

export function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("PNG 编码失败"));
        return;
      }
      blob.arrayBuffer().then((buf) => resolve(new Uint8Array(buf)), reject);
    }, "image/png");
  });
}

export async function renderIconSizes(
  source: HTMLImageElement,
  sizes: number[],
  opts: IconRenderOptions,
): Promise<RenderedIcon[]> {
  const master = renderMasterCanvas(source, opts);
  const unique = Array.from(new Set(sizes)).sort((a, b) => a - b);
  const results: RenderedIcon[] = [];
  for (const size of unique) {
    const canvas = downsampleCanvas(master, size, opts.progressiveAA);
    const pngBytes = await canvasToPngBytes(canvas);
    const dataUrl = canvas.toDataURL("image/png");
    results.push({ size, dataUrl, pngBytes });
  }
  return results;
}

/**
 * 构造标准 Windows 多尺寸 .ico 二进制文件（Vista+ PNG-in-ICO 无损 RGBA 格式）。
 */
export function buildIcoBytes(entries: Array<{ size: number; pngBytes: Uint8Array }>): Uint8Array {
  const sorted = [...entries]
    .filter((e) => e.size >= 1 && e.size <= 256)
    .sort((a, b) => a.size - b.size);
  if (sorted.length === 0) {
    throw new Error("ICO 至少需要一个 1~256 px 的尺寸");
  }

  const headerSize = 6;
  const dirEntrySize = 16;
  const dirTotal = headerSize + dirEntrySize * sorted.length;
  const totalBytes = dirTotal + sorted.reduce((sum, e) => sum + e.pngBytes.length, 0);

  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);

  // ICONDIR
  view.setUint16(0, 0, true); // reserved
  view.setUint16(2, 1, true); // type = 1 (ICO)
  view.setUint16(4, sorted.length, true); // count

  let offset = dirTotal;
  sorted.forEach((entry, idx) => {
    const base = headerSize + idx * dirEntrySize;
    const dim = entry.size >= 256 ? 0 : entry.size;
    out[base + 0] = dim; // width
    out[base + 1] = dim; // height
    out[base + 2] = 0; // colorCount (0 = >=256 colors)
    out[base + 3] = 0; // reserved
    view.setUint16(base + 4, 1, true); // planes
    view.setUint16(base + 6, 32, true); // bitCount (32-bit RGBA)
    view.setUint32(base + 8, entry.pngBytes.length, true); // bytesInRes
    view.setUint32(base + 12, offset, true); // imageOffset
    out.set(entry.pngBytes, offset);
    offset += entry.pngBytes.length;
  });

  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function loadImageFromUrl(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("图片解码失败，请确认文件格式有效"));
    img.src = url;
  });
}

function isPngMagic(bytes: Uint8Array, offset: number): boolean {
  return (
    offset + 8 <= bytes.length &&
    bytes[offset] === 0x89 &&
    bytes[offset + 1] === 0x50 &&
    bytes[offset + 2] === 0x4e &&
    bytes[offset + 3] === 0x47
  );
}

/**
 * 从 .ico 文件中提取分辨率最高的一帧（PNG 直接抽帧，BMP 则重建单帧 ICO 交给浏览器解码，避免默认取到 16x16）。
 */
export function extractBestIcoBlob(bytes: Uint8Array): Blob {
  if (bytes.length < 6) {
    return new Blob([new Uint8Array(bytes)], { type: "image/x-icon" });
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const reserved = view.getUint16(0, true);
  const type = view.getUint16(2, true);
  const count = view.getUint16(4, true);
  if (reserved !== 0 || type !== 1 || count === 0 || 6 + count * 16 > bytes.length) {
    return new Blob([new Uint8Array(bytes)], { type: "image/x-icon" });
  }

  let bestScore = -1;
  let bestEntryIndex = -1;
  let bestOffset = 0;
  let bestSize = 0;

  for (let i = 0; i < count; i++) {
    const base = 6 + i * 16;
    const w = bytes[base] === 0 ? 256 : bytes[base];
    const h = bytes[base + 1] === 0 ? 256 : bytes[base + 1];
    const bitCount = view.getUint16(base + 6, true);
    const size = view.getUint32(base + 8, true);
    const offset = view.getUint32(base + 12, true);
    if (offset + size > bytes.length || size === 0) continue;
    const score = w * h * 100 + bitCount;
    if (score > bestScore) {
      bestScore = score;
      bestEntryIndex = i;
      bestOffset = offset;
      bestSize = size;
    }
  }

  if (bestEntryIndex < 0) {
    return new Blob([new Uint8Array(bytes)], { type: "image/x-icon" });
  }

  const slice = bytes.slice(bestOffset, bestOffset + bestSize);
  if (isPngMagic(slice, 0)) {
    return new Blob([slice], { type: "image/png" });
  }

  // 重建仅包含最大帧的单帧 ICO，确保浏览器解码最大尺寸而非首帧
  const single = new Uint8Array(22 + slice.length);
  const sv = new DataView(single.buffer);
  sv.setUint16(0, 0, true);
  sv.setUint16(2, 1, true);
  sv.setUint16(4, 1, true);
  const srcBase = 6 + bestEntryIndex * 16;
  single.set(bytes.subarray(srcBase, srcBase + 16), 6);
  sv.setUint32(14, slice.length, true);
  sv.setUint32(18, 22, true);
  single.set(slice, 22);
  return new Blob([single], { type: "image/x-icon" });
}

const MSIX_SCALES = [
  { suffix: "scale-100", factor: 1 },
  { suffix: "scale-125", factor: 1.25 },
  { suffix: "scale-150", factor: 1.5 },
  { suffix: "scale-200", factor: 2 },
  { suffix: "scale-400", factor: 4 },
] as const;

const MSIX_TARGET_SIZES = [16, 20, 24, 30, 32, 36, 40, 48, 60, 64, 72, 80, 96, 256] as const;

async function renderWideFromMaster(
  master: HTMLCanvasElement,
  width: number,
  height: number,
  opts: IconRenderOptions,
): Promise<Uint8Array> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { alpha: true })!;
  ctx.clearRect(0, 0, width, height);
  if (opts.bgMode === "solid") {
    ctx.fillStyle = opts.bgColor;
    ctx.fillRect(0, 0, width, height);
  }
  const iconSize = Math.max(16, Math.round(height * 0.62));
  const iconCanvas = downsampleCanvas(master, iconSize, opts.progressiveAA);
  const dx = Math.round((width - iconSize) / 2);
  const dy = Math.round((height - iconSize) / 2);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(iconCanvas, dx, dy, iconSize, iconSize);
  return canvasToPngBytes(canvas);
}

/**
 * 生成完整 MSIX / Microsoft Store Assets 目录所需的全部抗锯齿 PNG 图标。
 */
export async function buildMsixAssets(
  source: HTMLImageElement,
  opts: IconRenderOptions,
): Promise<Array<{ relPath: string; data: string }>> {
  const master = renderMasterCanvas(source, opts);
  const pngCache = new Map<number, string>();

  const getSquareB64 = async (size: number): Promise<string> => {
    const cached = pngCache.get(size);
    if (cached) return cached;
    const canvas = downsampleCanvas(master, size, opts.progressiveAA);
    const bytes = await canvasToPngBytes(canvas);
    const b64 = bytesToBase64(bytes);
    pngCache.set(size, b64);
    return b64;
  };

  const files: Array<{ relPath: string; data: string }> = [];

  const squareFamilies: Array<{ name: string; base: number }> = [
    { name: "StoreLogo", base: 50 },
    { name: "Square44x44Logo", base: 44 },
    { name: "Square71x71Logo", base: 71 },
    { name: "Square150x150Logo", base: 150 },
    { name: "Square310x310Logo", base: 310 },
  ];

  for (const fam of squareFamilies) {
    for (const sc of MSIX_SCALES) {
      const dim = Math.round(fam.base * sc.factor);
      files.push({
        relPath: `Assets/${fam.name}.${sc.suffix}.png`,
        data: await getSquareB64(dim),
      });
    }
  }

  for (const size of MSIX_TARGET_SIZES) {
    const b64 = await getSquareB64(size);
    files.push({
      relPath: `Assets/Square44x44Logo.targetsize-${size}.png`,
      data: b64,
    });
    files.push({
      relPath: `Assets/Square44x44Logo.targetsize-${size}_altform-unplated.png`,
      data: b64,
    });
  }

  const wideFamilies: Array<{ name: string; baseW: number; baseH: number }> = [
    { name: "Wide310x150Logo", baseW: 310, baseH: 150 },
    { name: "SplashScreen", baseW: 620, baseH: 300 },
  ];

  for (const fam of wideFamilies) {
    for (const sc of MSIX_SCALES) {
      const w = Math.round(fam.baseW * sc.factor);
      const h = Math.round(fam.baseH * sc.factor);
      const bytes = await renderWideFromMaster(master, w, h, opts);
      files.push({
        relPath: `Assets/${fam.name}.${sc.suffix}.png`,
        data: bytesToBase64(bytes),
      });
    }
  }

  return files;
}

export function createSampleIconSvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0A84FF"/>
      <stop offset="55%" stop-color="#5E5CE6"/>
      <stop offset="100%" stop-color="#BF5AF2"/>
    </linearGradient>
    <linearGradient id="shine" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.34"/>
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="112" fill="url(#bg)"/>
  <rect x="20" y="20" width="472" height="236" rx="96" fill="url(#shine)"/>
  <circle cx="256" cy="256" r="126" fill="none" stroke="#FFFFFF" stroke-width="26" stroke-opacity="0.92"/>
  <circle cx="256" cy="256" r="54" fill="#FFFFFF" fill-opacity="0.95"/>
  <path d="M256 84v48M256 380v48M84 256h48M380 256h48" stroke="#FFFFFF" stroke-width="26" stroke-linecap="round"/>
</svg>`;
}
