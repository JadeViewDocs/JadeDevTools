import {
  Check,
  ClipboardPaste,
  Copy,
  Download,
  ImagePlus,
  LoaderCircle,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import { AnimatePresence, motion, useReducedMotionConfig, useSpring } from "motion/react";

import { ColorPicker } from "../components/ColorPicker";
import { SegmentedControl } from "../components/SegmentedControl";
import { hasJadeBridge, hasJadeDialog, hostApi } from "../lib/bridge";
import { copyToClipboard } from "../lib/clipboard";
import {
  blobToDataUrl,
  buildQr,
  dataUrlFromBase64,
  decodeQrImage,
  inspectQrContent,
  QR_ALIGN_STYLES,
  QR_EC_LEVELS,
  QR_EYE_DOTS,
  QR_EYE_FRAMES,
  QR_GRADIENT_KINDS,
  QR_MODULE_SHAPES,
  QR_SAMPLES,
  utf8ToBase64,
  type QrContentInfo,
  type QrDecodeResult,
  type QrGenerateOptions,
  type QrMeta,
} from "../lib/qrcode";
import { qrWorkspaceStore, type QrWorkspace } from "../lib/stores";

type Mode = "generate" | "decode";
type DecodedItem = { source: string; result: QrDecodeResult; info: QrContentInfo };
type PickedImage = { name: string; dataUrl: string };

/** 一键套用整套美化参数，省得逐个调 */
const QR_STYLE_PRESETS: ReadonlyArray<{ label: string; patch: Partial<QrWorkspace> }> = [
  { label: "经典", patch: { shape: "square", eyeFrame: "square", eyeDot: "square", align: "module", gradient: "none" } },
  { label: "圆润", patch: { shape: "rounded", eyeFrame: "rounded", eyeDot: "rounded", align: "rounded", gradient: "none" } },
  { label: "圆点", patch: { shape: "dots", eyeFrame: "circle", eyeDot: "circle", align: "circle", gradient: "none" } },
  { label: "线条", patch: { shape: "hbar", eyeFrame: "square", eyeDot: "square", align: "module", gradient: "none" } },
  { label: "渐变", patch: { shape: "rounded", eyeFrame: "rounded", eyeDot: "rounded", align: "rounded", gradient: "linear" } },
];

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** WebView 有时只给 file:// URI，转成宿主 readFileBase64 能用的本地路径 */
function localPathFromDrop(value: string): string {
  let path = value.trim();
  if (/^file:\/\//i.test(path)) {
    path = decodeURIComponent(path.replace(/^file:\/\//i, ""));
    // Windows: file:///C:/x.png → C:/x.png
    if (/^\/[A-Za-z]:\//.test(path)) path = path.slice(1);
  }
  return path;
}

function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function QrCodePage() {
  const [mode, setMode] = useState<Mode>("generate");
  const [workspace, setWorkspace] = useState<QrWorkspace>(() => {
    const stored = { ...qrWorkspaceStore.get() };
    // 已下线的样式值（旧数据）回落到默认，避免分段控件没有任何选中项
    if (!QR_MODULE_SHAPES.some((item) => item.value === stored.shape)) stored.shape = "square";
    if (!QR_EYE_FRAMES.some((item) => item.value === stored.eyeFrame)) stored.eyeFrame = "square";
    if (!QR_EYE_DOTS.some((item) => item.value === stored.eyeDot)) stored.eyeDot = "square";
    if (!QR_ALIGN_STYLES.some((item) => item.value === stored.align)) stored.align = "module";
    return stored;
  });
  const [qr, setQr] = useState<{ png: string; svg: string; meta: QrMeta } | null>(null);
  const [genError, setGenError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [decoding, setDecoding] = useState(false);
  const [decoded, setDecoded] = useState<DecodedItem[]>([]);
  const [decodeErrors, setDecodeErrors] = useState<string[]>([]);
  const [dropping, setDropping] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const noticeTimer = useRef<number | undefined>(undefined);
  const latestWorkspace = useRef(workspace);
  const dragPointerReady = useRef(false);
  const dragHasFiles = useRef(false);
  const droppingRef = useRef(false);

  const reduceMotion = useReducedMotionConfig();
  // 直接驱动弹簧，不经过中间 MotionValue；jump 保证首次就位不从左上角飞过来
  const smoothX = useSpring(0, { stiffness: 420, damping: 34, mass: 0.5 });
  const smoothY = useSpring(0, { stiffness: 420, damping: 34, mass: 0.5 });

  const trackPointer = (event: DragEvent<HTMLDivElement>) => {
    const x = event.clientX + 14;
    const y = event.clientY + 14;
    if (dragPointerReady.current) {
      smoothX.set(x);
      smoothY.set(y);
    } else {
      smoothX.jump(x);
      smoothY.jump(y);
      dragPointerReady.current = true;
    }
  };

  const setDroppingState = (active: boolean) => {
    if (droppingRef.current === active) return;
    droppingRef.current = active;
    setDropping(active);
  };

  const options: QrGenerateOptions = useMemo(
    () => ({
      level: workspace.level,
      size: clamp(workspace.size || 256, 64, 1024),
      margin: clamp(workspace.margin || 0, 0, 20),
      dark: workspace.dark,
      light: workspace.light,
      shape: workspace.shape,
      eyeFrame: workspace.eyeFrame,
      eyeDot: workspace.eyeDot,
      align: workspace.align,
      gradient: workspace.gradient,
      gradientTo: workspace.gradientTo,
      transparent: workspace.transparent,
    }),
    [workspace],
  );

  const flash = (message: string) => {
    setNotice(message);
    window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 1600);
  };

  const patch = (partial: Partial<QrWorkspace>) => setWorkspace((prev) => ({ ...prev, ...partial }));

  // 内容或参数变化即重建，异步渲染期间保留上一张图，避免预览闪烁
  useEffect(() => {
    if (!workspace.text.trim()) {
      setQr(null);
      setGenError(null);
      return;
    }
    let cancelled = false;
    try {
      const built = buildQr(workspace.text, options);
      void Promise.all([built.png, built.svg])
        .then(([png, svg]) => {
          if (!cancelled) {
            setQr({ png, svg, meta: built.meta });
            setGenError(null);
          }
        })
        .catch((error: unknown) => {
          if (!cancelled) setGenError((error as Error).message || "生成二维码失败");
        });
    } catch (error) {
      setQr(null);
      setGenError((error as Error).message || "生成二维码失败");
    }
    return () => {
      cancelled = true;
    };
  }, [workspace.text, options]);

  // 防抖落盘；立刻切页时用卸载补写保住最后一次输入
  useEffect(() => {
    latestWorkspace.current = workspace;
    const timer = window.setTimeout(() => qrWorkspaceStore.set(workspace), 250);
    return () => window.clearTimeout(timer);
  }, [workspace]);

  useEffect(() => () => {
    window.clearTimeout(noticeTimer.current);
    qrWorkspaceStore.set(latestWorkspace.current);
  }, []);

  const copyText = async (value: string, what: string) => {
    if (!value) return;
    if (await copyToClipboard(value)) flash(`已复制${what}`);
    else flash("复制失败");
  };

  const copyImage = async () => {
    if (!qr) return;
    try {
      const blob = await (await fetch(qr.png)).blob();
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      flash("已复制图片");
    } catch {
      flash("当前环境不支持复制图片，请保存 PNG");
    }
  };

  const save = async (format: "png" | "svg") => {
    if (!qr) return;
    const ext = format;
    const data = format === "png" ? qr.png.split(",")[1] ?? "" : utf8ToBase64(qr.svg);
    const filename = `qrcode.${ext}`;
    if (hasJadeDialog()) {
      try {
        const result = await window.jade!.dialog!.showSaveDialog({
          title: format === "png" ? "保存二维码 PNG" : "保存二维码 SVG",
          defaultPath: filename,
          filters: [{ name: format === "png" ? "PNG 图片" : "SVG 矢量图", extensions: [ext] }],
        });
        if (result.canceled) return;
        let path = result.filePath;
        if (!new RegExp(`\\.${ext}$`, "i").test(path)) path += `.${ext}`;
        await hostApi.writeFileBase64(path, data);
        flash(`已保存到 ${path}`);
      } catch (error) {
        flash(`保存失败：${(error as Error).message}`);
      }
      return;
    }
    // 浏览器预览（没有 JadeView）时用下载链接，功能不依赖宿主也能验证
    const blob = format === "png" ? await (await fetch(qr.png)).blob() : new Blob([qr.svg], { type: "image/svg+xml" });
    downloadBlob(blob, filename);
    flash(`已下载 ${filename}`);
  };

  const runDecode = async (images: PickedImage[]) => {
    const results: DecodedItem[] = [];
    const failures: string[] = [];
    for (const image of images) {
      try {
        const result = await decodeQrImage(image.dataUrl);
        if (result) results.push({ source: image.name, result, info: inspectQrContent(result.text) });
        else failures.push(`${image.name}：未检测到二维码`);
      } catch (error) {
        failures.push(`${image.name}：${(error as Error).message}`);
      }
    }
    setDecoded(results);
    setDecodeErrors(failures.length ? failures : images.length ? [] : ["没有可解码的图片"]);
  };

  const openImages = async () => {
    if (decoding) return;
    if (!hasJadeDialog()) {
      fileInputRef.current?.click();
      return;
    }
    setDecoding(true);
    setDecodeErrors([]);
    try {
      const picked = await window.jade!.dialog!.showOpenDialog({
        title: "选择二维码图片",
        filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "bmp", "webp", "gif"] }],
        properties: ["openFile", "multiSelections"],
      });
      if (picked.canceled) return;
      const images: PickedImage[] = [];
      const failures: string[] = [];
      for (const path of picked.filePaths) {
        try {
          const file = await hostApi.readFileBase64(path);
          images.push({ name: file.name, dataUrl: dataUrlFromBase64(file.mime, file.data) });
        } catch (error) {
          failures.push(`${path}：${(error as Error).message}`);
        }
      }
      setDecodeErrors(failures);
      await runDecode(images);
    } catch (error) {
      setDecodeErrors([`选择文件失败：${(error as Error).message}`]);
    } finally {
      setDecoding(false);
    }
  };

  const decodeBrowserFiles = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []).filter((file) => file.type.startsWith("image/"));
    event.target.value = "";
    if (!files.length) return;
    setDecoding(true);
    try {
      const images = await Promise.all(
        files.map(async (file) => ({ name: file.name, dataUrl: await blobToDataUrl(file) })),
      );
      await runDecode(images);
    } catch (error) {
      setDecodeErrors([`读取图片失败：${(error as Error).message}`]);
    } finally {
      setDecoding(false);
    }
  };

  /**
   * 页面级拖放：宿主里也生效，不依赖原生对话框。
   * 优先读 dataTransfer.files（浏览器和 WebView 都给），
   * 拿不到内容时退回 uri-list / 纯文本里的本地路径，交给宿主 IPC 读。
   */
  const handleDrop = async (event: DragEvent<HTMLDivElement>) => {
    setDroppingState(false);
    dragPointerReady.current = false;
    // 合成事件的 types 可能为空，用 dragenter 时记录的结果兜底
    const hasFiles = dragHasFiles.current || Array.from(event.dataTransfer.types).includes("Files");
    dragHasFiles.current = false;
    // 拖文字进编辑框时不要抢默认行为
    if (!hasFiles) return;
    event.preventDefault();
    if (decoding) return;

    const imageFiles = Array.from(event.dataTransfer.files).filter(
      (file) => file.type.startsWith("image/") || /\.(png|jpe?g|bmp|webp|gif)$/i.test(file.name),
    );
    const images: PickedImage[] = [];
    const failures: string[] = [];

    for (const file of imageFiles) {
      try {
        images.push({ name: file.name, dataUrl: await blobToDataUrl(file) });
      } catch (error) {
        failures.push(`${file.name}：${(error as Error).message}`);
      }
    }

    // WebView 的拖拽有时只有路径文本，没有可读的 File
    if (!images.length && hasJadeBridge()) {
      const raw = event.dataTransfer.getData("text/uri-list") || event.dataTransfer.getData("text/plain") || "";
      const paths = raw.split(/[\r\n]+/).map(localPathFromDrop).filter((path) => path && !path.startsWith("#"));
      for (const path of paths) {
        try {
          const file = await hostApi.readFileBase64(path);
          images.push({ name: file.name, dataUrl: dataUrlFromBase64(file.mime, file.data) });
        } catch (error) {
          failures.push(`${path}：${(error as Error).message}`);
        }
      }
    }

    setMode("decode");
    if (!images.length) {
      setDecodeErrors([...failures, "拖入的内容里没有可识别的图片"]);
      return;
    }
    setDecoding(true);
    setDecodeErrors(failures);
    try {
      await runDecode(images);
    } finally {
      setDecoding(false);
    }
  };

  const meta = qr?.meta;
  const bytes = new TextEncoder().encode(workspace.text).length;

  return (
    <div className="page-scroll qr-scroll">
      <div
        className="page-container qr-page"
        onDragEnter={(event) => {
          // types 只在进入时读一次：dragover 每次读会明显拖慢 WebView 的拖拽
          dragHasFiles.current = Array.from(event.dataTransfer.types).includes("Files");
          if (!dragHasFiles.current) return;
          event.preventDefault();
          trackPointer(event);
          setDroppingState(true);
          if (mode !== "decode") setMode("decode");
        }}
        onDragOver={(event) => {
          if (!dragHasFiles.current) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
          trackPointer(event);
        }}
        onDragLeave={(event) => {
          if (!dragHasFiles.current) return;
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            dragHasFiles.current = false;
            setDroppingState(false);
            dragPointerReady.current = false;
          }
        }}
        onDrop={(event) => void handleDrop(event)}
      >
        <div className="page-head">
          <div>
            <p>文本生成与图片解码 · 支持 PNG / SVG、纠错级别与本地文件</p>
          </div>
          <div className="page-head__actions">
            {notice ? <span className="qr-notice"><Check size={12} />{notice}</span> : null}
            <SegmentedControl
              label="工具模式"
              value={mode}
              options={[
                { value: "generate", label: "生成" },
                { value: "decode", label: "解码" },
              ]}
              onChange={(next) => setMode(next)}
            />
          </div>
        </div>

        {mode === "generate" ? (
          <div className="qr-grid">
            <section className="prop-card qr-form">
              <div className="prop-card__head">
                <span>内容</span>
                <span className="codec-count">
                  {workspace.text.length} 字符 · {bytes} 字节
                </span>
              </div>
              <div className="qr-form__body">
                <textarea
                  className="codec-text qr-text"
                  value={workspace.text}
                  onChange={(event) => patch({ text: event.target.value })}
                  placeholder="输入文字、网址或 WiFi 配置，二维码实时生成"
                  spellCheck={false}
                />
                <div className="qr-samples">
                  {QR_SAMPLES.map((sample) => (
                    <button
                      key={sample.label}
                      type="button"
                      className="codec-tab"
                      title={sample.value}
                      onClick={() => patch({ text: sample.value })}
                    >
                      {sample.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="btn btn--tiny qr-samples__clear"
                    disabled={!workspace.text}
                    onClick={() => patch({ text: "" })}
                  >
                    <Trash2 size={12} />
                    清空
                  </button>
                </div>

                <div className="qr-options">
                  <label className="qr-field">
                    <span>纠错</span>
                    <SegmentedControl
                      label="纠错级别"
                      value={workspace.level}
                      options={QR_EC_LEVELS.map((level) => ({ value: level, label: level }))}
                      onChange={(level) => patch({ level })}
                    />
                  </label>
                  <label className="qr-field">
                    <span>尺寸</span>
                    <input
                      type="number"
                      className="form-input qr-number"
                      min={64}
                      max={1024}
                      step={16}
                      value={workspace.size}
                      onChange={(event) => patch({ size: clamp(event.target.valueAsNumber || 64, 64, 1024) })}
                    />
                    <span className="qr-unit">px</span>
                  </label>
                  <label className="qr-field">
                    <span>边距</span>
                    <input
                      type="number"
                      className="form-input qr-number"
                      min={0}
                      max={20}
                      step={1}
                      value={workspace.margin}
                      onChange={(event) => patch({ margin: clamp(event.target.valueAsNumber || 0, 0, 20) })}
                    />
                    <span className="qr-unit">格</span>
                  </label>
                  <div className="qr-field qr-field--color">
                    <span>前景</span>
                    <ColorPicker label="二维码前景色" value={workspace.dark} allowAlpha={false}
                      onChange={(dark) => patch({ dark })} />
                  </div>
                  <div className="qr-field qr-field--color">
                    <span>背景</span>
                    <ColorPicker label="二维码背景色" value={workspace.light}
                      onChange={(light) => patch({ light })} />
                  </div>
                </div>

                <div className="qr-beautify">
                  <div className="qr-beautify__head">
                    <span>美化</span>
                    <div className="qr-presets">
                      {QR_STYLE_PRESETS.map((preset) => (
                        <button
                          key={preset.label}
                          type="button"
                          className="codec-tab"
                          onClick={() => patch(preset.patch)}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="qr-options">
                    <div className="qr-field">
                      <span>模块</span>
                      <SegmentedControl
                        label="模块形状"
                        value={workspace.shape}
                        options={QR_MODULE_SHAPES}
                        onChange={(shape) => patch({ shape })}
                      />
                    </div>
                    <div className="qr-field">
                      <span>外框</span>
                      <SegmentedControl
                        label="定位点外框"
                        value={workspace.eyeFrame}
                        options={QR_EYE_FRAMES}
                        onChange={(eyeFrame) => patch({ eyeFrame })}
                      />
                    </div>
                    <div className="qr-field">
                      <span>内点</span>
                      <SegmentedControl
                        label="定位点内点"
                        value={workspace.eyeDot}
                        options={QR_EYE_DOTS}
                        onChange={(eyeDot) => patch({ eyeDot })}
                      />
                    </div>
                    <div className="qr-field">
                      <span>辅助</span>
                      <SegmentedControl
                        label="辅助标记"
                        value={workspace.align}
                        options={QR_ALIGN_STYLES}
                        onChange={(align) => patch({ align })}
                      />
                    </div>
                    <div className="qr-field">
                      <span>渐变</span>
                      <SegmentedControl
                        label="前景渐变"
                        value={workspace.gradient}
                        options={QR_GRADIENT_KINDS}
                        onChange={(gradient) => patch({ gradient })}
                      />
                    </div>
                    {workspace.gradient !== "none" ? (
                      <div className="qr-field qr-field--color">
                        <span>渐变至</span>
                        <ColorPicker label="渐变终点色" value={workspace.gradientTo} allowAlpha={false}
                          onChange={(gradientTo) => patch({ gradientTo })} />
                      </div>
                    ) : null}
                    <label className="qr-field qr-check">
                      <input
                        type="checkbox"
                        checked={workspace.transparent}
                        onChange={(event) => patch({ transparent: event.target.checked })}
                      />
                      透明背景
                    </label>
                  </div>
                </div>
                {genError ? <div className="codec-error">{genError}</div> : null}
              </div>
            </section>

            <section className="prop-card qr-preview">
              <div className="prop-card__head">
                <span>预览</span>
                <span className="codec-count">
                  {meta ? `版本 ${meta.version} · ${meta.modules}×${meta.modules}` : "等待输入"}
                </span>
              </div>
              <div className="qr-preview__body">
                {qr ? (
                  <img
                    className={`qr-image${workspace.transparent ? " is-transparent" : ""}`}
                    src={qr.png}
                    alt="二维码预览"
                  />
                ) : (
                  <div className="qr-empty">
                    <Sparkles size={22} />
                    <span>输入内容后这里会显示二维码</span>
                  </div>
                )}
              </div>
              <div className="qr-preview__actions">
                <button type="button" className="btn btn--primary" disabled={!qr} onClick={() => void save("png")}>
                  <Download size={13} />
                  PNG
                </button>
                <button type="button" className="btn" disabled={!qr} onClick={() => void save("svg")}>
                  <Download size={13} />
                  SVG
                </button>
                <button type="button" className="btn" disabled={!qr} onClick={() => void copyImage()}>
                  <Copy size={13} />
                  图片
                </button>
                <button type="button" className="btn" disabled={!qr} onClick={() => void copyText(workspace.text, "内容")}>
                  <ClipboardPaste size={13} />
                  内容
                </button>
              </div>
            </section>
          </div>
        ) : (
          <div className="qr-decode">
            <motion.div
              className={`qr-dropzone${dropping ? " is-dropping" : ""}`}
              role="button"
              tabIndex={0}
              animate={{ scale: dropping && !reduceMotion ? 1.015 : 1 }}
              transition={reduceMotion ? { duration: 0 } : { type: "spring", stiffness: 300, damping: 26 }}
              onClick={() => void openImages()}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  void openImages();
                }
              }}
            >
              {decoding ? <LoaderCircle className="qr-spin" size={26} /> : <ImagePlus size={26} />}
              <strong>{decoding ? "正在解码…" : "选择图片，或拖到这里"}</strong>
              <span>支持一次选择多张图片逐个识别（PNG / JPG / WebP / GIF）</span>
            </motion.div>

            <div className="qr-results">
              <div className="prop-card__head">
                <span>解码结果</span>
                <span className="codec-count">{decoded.length ? `${decoded.length} 个二维码` : "—"}</span>
              </div>
              {decoded.length ? (
                decoded.map((item, index) => (
                  <div className="qr-result" key={`${item.source}-${index}`}>
                    <div className="qr-result__meta">
                      <span className="qr-kind">{item.info.label}</span>
                      <span className="codec-count" title={item.source}>
                        {item.source} · 版本 {item.result.version} · {item.result.width}×{item.result.height}
                      </span>
                      <button
                        type="button"
                        className="btn btn--tiny"
                        onClick={() => void copyText(item.result.text, "结果")}
                      >
                        <Copy size={12} />
                        复制
                      </button>
                    </div>
                    <pre className="qr-result__text">{item.result.text}</pre>
                  </div>
                ))
              ) : (
                <div className="qr-empty qr-empty--result">
                  <ImagePlus size={20} />
                  <span>识别到的二维码内容会显示在这里</span>
                </div>
              )}
              {decodeErrors.map((message, index) => (
                <div className="codec-error" key={`${message}-${index}`}>
                  {message}
                </div>
              ))}
            </div>
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(event) => void decodeBrowserFiles(event)}
        />

        <AnimatePresence>
          {dropping ? (
            <motion.div
              className="qr-drag-ghost"
              style={{ x: smoothX, y: smoothY }}
              initial={reduceMotion ? false : { opacity: 0, scale: 0.86 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={reduceMotion ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, scale: 0.9, transition: { duration: 0.16 } }}
              transition={reduceMotion ? { duration: 0 } : { type: "spring", stiffness: 320, damping: 26 }}
              aria-hidden="true"
            >
              <ImagePlus size={13} />
              松开即可解码
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </div>
  );
}
