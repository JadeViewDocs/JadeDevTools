import {
  Check,
  Download,
  FolderOutput,
  ImagePlus,
  Layers,
  Sparkles,
  Upload,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";

import { hasJadeBridge, hostApi } from "../lib/bridge";
import {
  ALL_ICON_SIZES,
  buildIcoBytes,
  buildMsixAssets,
  bytesToBase64,
  createSampleIconSvg,
  DEFAULT_WINDOWS_SIZES,
  extractBestIcoBlob,
  LINUX_PNG_SIZES,
  loadImageFromUrl,
  renderIconSizes,
  WINDOWS_ICO_SIZES,
  type IconRenderOptions,
  type RenderedIcon,
} from "../lib/iconGen";

function formatBytes(len: number): string {
  if (len < 1024) return `${len} B`;
  return `${(len / 1024).toFixed(1)} KB`;
}

function sanitizeName(raw: string): string {
  const cleaned = raw.trim().replace(/[<>:"/\\|?*\s]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned || "app-icon";
}

function downloadBlob(bytes: Uint8Array, filename: string, mime: string) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function IconGenPage() {
  const [iconName, setIconName] = useState("app-icon");
  const [sourceName, setSourceName] = useState("示例矢量图标.svg");
  const [sourceSvgText, setSourceSvgText] = useState<string | null>(() => createSampleIconSvg());
  const [sourceImg, setSourceImg] = useState<HTMLImageElement | null>(null);
  const [sourceMeta, setSourceMeta] = useState<{ w: number; h: number } | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const [radiusPct, setRadiusPct] = useState(18);
  const [paddingPct, setPaddingPct] = useState(4);
  const [fit, setFit] = useState<"contain" | "cover">("contain");
  const [bgMode, setBgMode] = useState<"transparent" | "solid">("transparent");
  const [bgColor, setBgColor] = useState("#0a84ff");
  const [progressiveAA, setProgressiveAA] = useState(true);

  const [winSizes, setWinSizes] = useState<number[]>(() => [...DEFAULT_WINDOWS_SIZES]);
  const [linuxSizes, setLinuxSizes] = useState<number[]>(() => [...LINUX_PNG_SIZES]);

  const [rendered, setRendered] = useState<RenderedIcon[]>([]);
  const [rendering, setRendering] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadFromUrl = useCallback(async (url: string, name: string, svgText: string | null) => {
    try {
      const img = await loadImageFromUrl(url);
      setSourceImg(img);
      setSourceName(name);
      setSourceSvgText(svgText);
      setSourceMeta({ w: img.naturalWidth || img.width, h: img.naturalHeight || img.height });
      setStatusMsg(null);
    } catch (error) {
      setStatusMsg(error instanceof Error ? error.message : String(error));
    }
  }, []);

  // Load sample icon on mount
  useEffect(() => {
    const svg = createSampleIconSvg();
    const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    void loadFromUrl(url, "示例矢量图标.svg", svg).finally(() => URL.revokeObjectURL(url));
  }, [loadFromUrl]);

  const activeAllSizes = useMemo(
    () => Array.from(new Set([...winSizes, ...linuxSizes])).sort((a, b) => a - b),
    [winSizes, linuxSizes],
  );

  const renderOpts: IconRenderOptions = useMemo(
    () => ({ radiusPct, paddingPct, fit, bgMode, bgColor, progressiveAA }),
    [radiusPct, paddingPct, fit, bgMode, bgColor, progressiveAA],
  );

  useEffect(() => {
    if (!sourceImg) return;
    let cancelled = false;
    setRendering(true);
    const sizesToRender = activeAllSizes.length > 0 ? activeAllSizes : [...ALL_ICON_SIZES];
    void renderIconSizes(sourceImg, sizesToRender, renderOpts)
      .then((list) => {
        if (!cancelled) setRendered(list);
      })
      .catch((error) => {
        if (!cancelled) setStatusMsg(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (!cancelled) setRendering(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sourceImg, activeAllSizes, renderOpts]);

  const loadFromBytes = useCallback(
    async (bytes: Uint8Array, name: string, mimeHint: string) => {
      const lower = name.toLowerCase();
      const isSvg = mimeHint.includes("svg") || lower.endsWith(".svg");
      const isIco = mimeHint.includes("icon") || lower.endsWith(".ico");
      const svgText = isSvg ? new TextDecoder().decode(bytes) : null;
      const blob = isIco
        ? extractBestIcoBlob(bytes)
        : new Blob([new Uint8Array(bytes)], { type: isSvg ? "image/svg+xml" : mimeHint || "image/png" });
      const url = URL.createObjectURL(blob);
      setIconName(sanitizeName(name.replace(/\.[^.]+$/, "")));
      try {
        await loadFromUrl(url, name, svgText);
      } finally {
        URL.revokeObjectURL(url);
      }
    },
    [loadFromUrl],
  );

  const handleLocalFile = useCallback(
    async (file: File) => {
      const buf = await file.arrayBuffer();
      await loadFromBytes(new Uint8Array(buf), file.name, file.type);
    },
    [loadFromBytes],
  );

  const handlePickFile = async () => {
    if (hasJadeBridge() && window.jade?.dialog?.showOpenDialog) {
      const picked = await window.jade.dialog.showOpenDialog({
        title: "选择源图标或图片",
        filters: [
          { name: "图片 / SVG / ICO", extensions: ["png", "svg", "ico", "jpg", "jpeg", "webp"] },
        ],
        properties: ["openFile"],
      });
      if (picked.canceled || !picked.filePaths?.[0]) return;
      const filePath = picked.filePaths[0];
      const payload = await hostApi.readFileBase64(filePath);
      const binary = atob(payload.data);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      await loadFromBytes(bytes, payload.name, payload.mime);
      return;
    }
    fileInputRef.current?.click();
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void handleLocalFile(file);
  };

  const toggleSize = (list: number[], setList: (next: number[]) => void, size: number) => {
    if (list.includes(size)) {
      if (list.length <= 1) return;
      setList(list.filter((s) => s !== size));
    } else {
      setList([...list, size].sort((a, b) => a - b));
    }
  };

  const icoSizeBytes = useMemo(() => {
    const entries = rendered.filter((r) => winSizes.includes(r.size) && r.size <= 256);
    if (entries.length === 0) return 0;
    return 6 + entries.length * 16 + entries.reduce((sum, e) => sum + e.pngBytes.length, 0);
  }, [rendered, winSizes]);

  const handleExportIco = async () => {
    const entries = rendered.filter((r) => winSizes.includes(r.size) && r.size <= 256);
    if (entries.length === 0) {
      setStatusMsg("请至少选择一个 16~256 px 的 Windows ICO 尺寸");
      return;
    }
    setExporting(true);
    try {
      const ico = buildIcoBytes(entries);
      const safeName = sanitizeName(iconName);
      if (hasJadeBridge() && window.jade?.dialog?.showSaveDialog) {
        const res = await window.jade.dialog.showSaveDialog({
          title: "保存 Windows 多尺寸 ICO",
          defaultPath: `${safeName}.ico`,
          filters: [{ name: "Windows 图标", extensions: ["ico"] }],
        });
        if (!res.canceled && res.filePath) {
          await hostApi.writeFileBase64(res.filePath, bytesToBase64(ico));
          setStatusMsg(`已导出 ${res.filePath}（含 ${entries.length} 个尺寸）`);
        }
      } else {
        downloadBlob(ico, `${safeName}.ico`, "image/x-icon");
        setStatusMsg(`已下载 ${safeName}.ico`);
      }
    } catch (error) {
      setStatusMsg(error instanceof Error ? error.message : String(error));
    } finally {
      setExporting(false);
    }
  };

  const exportToDirectory = async (mode: "png" | "all") => {
    if (!hasJadeBridge() || !window.jade?.dialog?.showOpenDialog) {
      setStatusMsg("批量导出目录需要在 JadeView 桌面窗口中运行；单张 PNG 可点击右侧尺寸卡片直接下载");
      return;
    }
    const picked = await window.jade.dialog.showOpenDialog({
      title: mode === "all" ? "选择导出根目录（生成 Windows ICO + Linux hicolor + PNG）" : "选择导出 PNG 目录",
      properties: ["openDirectory", "createDirectory"],
    });
    if (picked.canceled || !picked.filePaths?.[0]) return;

    setExporting(true);
    try {
      const dir = picked.filePaths[0];
      const safeName = sanitizeName(iconName);
      const files: Array<{ relPath: string; data: string }> = [];

      if (mode === "png") {
        for (const item of rendered) {
          files.push({
            relPath: `${safeName}-${item.size}x${item.size}.png`,
            data: bytesToBase64(item.pngBytes),
          });
        }
      } else {
        const icoEntries = rendered.filter((r) => winSizes.includes(r.size) && r.size <= 256);
        if (icoEntries.length > 0) {
          files.push({
            relPath: `windows/${safeName}.ico`,
            data: bytesToBase64(buildIcoBytes(icoEntries)),
          });
        }
        for (const item of rendered) {
          if (winSizes.includes(item.size)) {
            files.push({
              relPath: `windows/png/${safeName}-${item.size}x${item.size}.png`,
              data: bytesToBase64(item.pngBytes),
            });
          }
          if (linuxSizes.includes(item.size)) {
            files.push({
              relPath: `linux/hicolor/${item.size}x${item.size}/apps/${safeName}.png`,
              data: bytesToBase64(item.pngBytes),
            });
          }
          files.push({
            relPath: `png/${safeName}-${item.size}x${item.size}.png`,
            data: bytesToBase64(item.pngBytes),
          });
        }
        if (sourceSvgText) {
          const svgBytes = new TextEncoder().encode(sourceSvgText);
          files.push({
            relPath: `linux/hicolor/scalable/apps/${safeName}.svg`,
            data: bytesToBase64(svgBytes),
          });
        }
      }

      const res = await hostApi.writeFileBatch(dir, files);
      setStatusMsg(`已导出 ${res.count} 个文件到 ${res.dir}`);
    } catch (error) {
      setStatusMsg(error instanceof Error ? error.message : String(error));
    } finally {
      setExporting(false);
    }
  };

  const handleExportMsix = async () => {
    if (!sourceImg) return;
    if (!hasJadeBridge() || !window.jade?.dialog?.showOpenDialog) {
      setStatusMsg("批量导出 MSIX 目录需要在 JadeView 桌面窗口中运行");
      return;
    }
    const picked = await window.jade.dialog.showOpenDialog({
      title: "选择 MSIX 图标导出目录（将生成 Assets 文件夹）",
      properties: ["openDirectory", "createDirectory"],
    });
    if (picked.canceled || !picked.filePaths?.[0]) return;

    setExporting(true);
    setStatusMsg("正在生成全套 MSIX 抗锯齿图标...");
    try {
      const files = await buildMsixAssets(sourceImg, renderOpts);
      const res = await hostApi.writeFileBatch(picked.filePaths[0], files);
      setStatusMsg(`已导出 ${res.count} 个 MSIX 图标文件到 ${res.dir}\\Assets`);
    } catch (error) {
      setStatusMsg(error instanceof Error ? error.message : String(error));
    } finally {
      setExporting(false);
    }
  };

  const handleSaveSinglePng = async (item: RenderedIcon) => {
    const safeName = `${sanitizeName(iconName)}-${item.size}x${item.size}.png`;
    if (hasJadeBridge() && window.jade?.dialog?.showSaveDialog) {
      const res = await window.jade.dialog.showSaveDialog({
        title: `保存 ${item.size}×${item.size} PNG`,
        defaultPath: safeName,
        filters: [{ name: "PNG 图片", extensions: ["png"] }],
      });
      if (!res.canceled && res.filePath) {
        await hostApi.writeFileBase64(res.filePath, bytesToBase64(item.pngBytes));
        setStatusMsg(`已保存 ${res.filePath}`);
      }
      return;
    }
    downloadBlob(item.pngBytes, safeName, "image/png");
  };

  return (
    <div className="page-scroll">
      <div className="page-container" style={{ maxWidth: 1120 }}>
        <div className="icongen-layout">
          {/* Left: Source + Controls */}
          <div className="icongen-col">
            <div className="prop-card">
              <div className="prop-card__head">
                <span>源图标</span>
                {sourceMeta ? (
                  <span className="mono" style={{ fontWeight: 400 }}>
                    {sourceName} · {sourceMeta.w}×{sourceMeta.h}
                  </span>
                ) : null}
              </div>
              <div style={{ padding: 12 }}>
                <div
                  className={`icongen-dropzone${dragOver ? " is-over" : ""}`}
                  onClick={() => void handlePickFile()}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOver(true);
                  }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={handleDrop}
                >
                  <Upload size={18} strokeWidth={1.8} />
                  <div>
                    <div style={{ fontWeight: 600, color: "var(--text-1)" }}>点击选择或拖入图片 / SVG / ICO</div>
                    <div style={{ fontSize: 11.5, color: "var(--text-3)" }}>
                      推荐 512×512 以上 PNG 或 SVG，自动 1024px 超采样抗锯齿
                    </div>
                  </div>
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/svg+xml,image/jpeg,image/webp,.ico"
                  style={{ display: "none" }}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleLocalFile(file);
                    e.target.value = "";
                  }}
                />
              </div>
            </div>

            <div className="prop-card">
              <div className="prop-card__head">
                <span>外观与抗锯齿</span>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => {
                    const svg = createSampleIconSvg();
                    const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
                    const url = URL.createObjectURL(blob);
                    setIconName("app-icon");
                    void loadFromUrl(url, "示例矢量图标.svg", svg).finally(() => URL.revokeObjectURL(url));
                  }}
                  title="恢复示例矢量图标"
                >
                  <Sparkles size={12.5} />
                  <span>示例</span>
                </button>
              </div>
              <table className="prop-table">
                <tbody>
                  <tr>
                    <th>输出文件名</th>
                    <td>
                      <input
                        className="form-input mono"
                        style={{ width: "100%" }}
                        value={iconName}
                        onChange={(e) => setIconName(e.target.value)}
                        placeholder="app-icon"
                      />
                    </td>
                  </tr>
                  <tr>
                    <th>圆角 ({radiusPct}%)</th>
                    <td>
                      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        <input
                          type="range"
                          min={0}
                          max={50}
                          step={0.5}
                          value={radiusPct}
                          onChange={(e) => setRadiusPct(Number(e.target.value))}
                        />
                        <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                          {[
                            ["直角", 0],
                            ["Win11", 18],
                            ["macOS", 22.5],
                            ["圆形", 50],
                          ].map(([label, val]) => (
                            <button
                              key={String(label)}
                              type="button"
                              className={`icongen-chip${radiusPct === val ? " is-active" : ""}`}
                              onClick={() => setRadiusPct(Number(val))}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </td>
                  </tr>
                  <tr>
                    <th>安全边距 ({paddingPct}%)</th>
                    <td>
                      <input
                        type="range"
                        min={0}
                        max={24}
                        step={1}
                        style={{ width: "100%" }}
                        value={paddingPct}
                        onChange={(e) => setPaddingPct(Number(e.target.value))}
                      />
                    </td>
                  </tr>
                  <tr>
                    <th>填充背景</th>
                    <td>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <button
                          type="button"
                          className={`icongen-chip${bgMode === "transparent" ? " is-active" : ""}`}
                          onClick={() => setBgMode("transparent")}
                        >
                          透明
                        </button>
                        <button
                          type="button"
                          className={`icongen-chip${bgMode === "solid" ? " is-active" : ""}`}
                          onClick={() => setBgMode("solid")}
                        >
                          纯色
                        </button>
                        {bgMode === "solid" ? (
                          <input
                            type="color"
                            value={bgColor}
                            onChange={(e) => setBgColor(e.target.value)}
                            style={{ width: 28, height: 24, border: 0, background: "transparent", cursor: "pointer" }}
                          />
                        ) : null}
                      </div>
                    </td>
                  </tr>
                  <tr>
                    <th>缩放模式</th>
                    <td>
                      <div style={{ display: "flex", gap: 6 }}>
                        <button
                          type="button"
                          className={`icongen-chip${fit === "contain" ? " is-active" : ""}`}
                          onClick={() => setFit("contain")}
                        >
                          完整适应
                        </button>
                        <button
                          type="button"
                          className={`icongen-chip${fit === "cover" ? " is-active" : ""}`}
                          onClick={() => setFit("cover")}
                        >
                          裁剪铺满
                        </button>
                      </div>
                    </td>
                  </tr>
                  <tr>
                    <th>渐进抗锯齿</th>
                    <td>
                      <label style={{ display: "inline-flex", alignItems: "center", gap: 7, cursor: "pointer" }}>
                        <input
                          type="checkbox"
                          checked={progressiveAA}
                          onChange={(e) => setProgressiveAA(e.target.checked)}
                        />
                        <span>2× 阶梯降采样（小尺寸更平滑）</span>
                      </label>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div className="prop-card">
              <div className="prop-card__head">
                <span>目标平台尺寸</span>
                <span className="mono" style={{ fontWeight: 400 }}>
                  ICO ~{formatBytes(icoSizeBytes)}
                </span>
              </div>
              <div style={{ padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
                <div>
                  <div className="icongen-section-label">Windows .ico 集合（16~256 px）</div>
                  <div className="icongen-size-list">
                    {WINDOWS_ICO_SIZES.map((s) => {
                      const on = winSizes.includes(s);
                      return (
                        <button
                          key={`w-${s}`}
                          type="button"
                          className={`icongen-chip mono${on ? " is-active" : ""}`}
                          onClick={() => toggleSize(winSizes, setWinSizes, s)}
                        >
                          {on ? <Check size={11} /> : null}
                          {s}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <div className="icongen-section-label">Linux hicolor / PNG 尺寸（16~512 px）</div>
                  <div className="icongen-size-list">
                    {LINUX_PNG_SIZES.map((s) => {
                      const on = linuxSizes.includes(s);
                      return (
                        <button
                          key={`l-${s}`}
                          type="button"
                          className={`icongen-chip mono${on ? " is-active" : ""}`}
                          onClick={() => toggleSize(linuxSizes, setLinuxSizes, s)}
                        >
                          {on ? <Check size={11} /> : null}
                          {s}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Right: Export + Multi-size Preview */}
          <div className="icongen-col">
            <div className="prop-card">
              <div className="prop-card__head">
                <span>导出图标</span>
                <span style={{ fontWeight: 400, color: "var(--text-3)" }}>
                  {rendering ? "正在渲染抗锯齿尺寸..." : `已生成 ${rendered.length} 个尺寸`}
                </span>
              </div>
              <div style={{ padding: 12, display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                <button
                  type="button"
                  className="btn btn--primary"
                  disabled={exporting || rendering}
                  onClick={() => void handleExportIco()}
                >
                  <Download size={13.5} />
                  导出 Windows .ico
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={exporting || rendering}
                  onClick={() => void exportToDirectory("png")}
                >
                  <ImagePlus size={13.5} />
                  导出全部 PNG
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={exporting || rendering}
                  onClick={() => void exportToDirectory("all")}
                >
                  <FolderOutput size={13.5} />
                  导出 Windows + Linux 全套
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={exporting || rendering || !sourceImg}
                  onClick={() => void handleExportMsix()}
                  title="MSIX 是 Windows 现代应用打包格式（用于应用商店与安装包），一键生成所需全套 Assets 图标"
                >
                  <Layers size={13.5} />
                  导出 MSIX 全套
                </button>
              </div>
              {statusMsg ? (
                <div
                  style={{
                    padding: "8px 14px",
                    borderTop: "1px solid var(--border-hairline)",
                    fontSize: 12,
                    color: "var(--accent-text)",
                    wordBreak: "break-all",
                  }}
                >
                  {statusMsg}
                </div>
              ) : null}
            </div>

            <div className="prop-card">
              <div className="prop-card__head">
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <Layers size={13} />
                  多尺寸实时预览（点击任意卡片可单独保存 PNG）
                </span>
              </div>
              <div className="icongen-preview-grid">
                {[...rendered].reverse().map((item) => {
                  const previewPx = Math.min(96, Math.max(16, item.size));
                  const tags: string[] = [];
                  if (winSizes.includes(item.size)) tags.push("ICO");
                  if (linuxSizes.includes(item.size)) tags.push("Linux");
                  return (
                    <button
                      key={item.size}
                      type="button"
                      className="icongen-preview-tile"
                      onClick={() => void handleSaveSinglePng(item)}
                      title={`点击导出 ${item.size}×${item.size} PNG`}
                    >
                      <div className="icongen-checker">
                        <img
                          src={item.dataUrl}
                          alt={`${item.size}x${item.size}`}
                          width={previewPx}
                          height={previewPx}
                          style={{ width: previewPx, height: previewPx, objectFit: "contain" }}
                        />
                      </div>
                      <div className="icongen-preview-meta">
                        <span className="mono" style={{ fontWeight: 600 }}>
                          {item.size}×{item.size}
                        </span>
                        <span className="mono" style={{ color: "var(--text-3)", fontSize: 11 }}>
                          {formatBytes(item.pngBytes.length)}
                        </span>
                      </div>
                      <div className="icongen-preview-tags">
                        {tags.map((t) => (
                          <span key={t} className="badge">
                            {t}
                          </span>
                        ))}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
