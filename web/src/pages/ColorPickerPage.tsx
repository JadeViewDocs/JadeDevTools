import { Check, Copy, Pipette, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { SegmentedControl } from "../components/SegmentedControl";
import { copyToClipboard } from "../lib/clipboard";
import { hsvToRgb, rgbToHsv } from "../lib/color";
import { colorHistoryStore } from "../lib/stores";
import { usePersist } from "../lib/usePersist";

interface EyeDropperResult {
  sRGBHex: string;
}
interface EyeDropperCtor {
  new (): { open: () => Promise<EyeDropperResult> };
}

interface Rgb {
  r: number;
  g: number;
  b: number;
}

const clamp255 = (n: number) => Math.max(0, Math.min(255, Math.round(n)));

function hexToRgb(input: string): Rgb | null {
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(input.trim());
  if (!match) return null;
  let value = match[1];
  if (value.length === 3) {
    value = value
      .split("")
      .map((c) => c + c)
      .join("");
  }
  const num = Number.parseInt(value, 16);
  return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
}

function rgbToHex({ r, g, b }: Rgb): string {
  return `#${[r, g, b].map((c) => clamp255(c).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
}

function rgbToHsl({ r, g, b }: Rgb): { h: number; s: number; l: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h /= 6;
  }
  return { h: Math.round(h * 360), s: Math.round(s * 100), l: Math.round(l * 100) };
}

/** Ant Design 色阶算法：5 个浅色 + 主色 + 4 个深色，共 10 阶。 */
const ANTD_HUE_STEP = 2;
const ANTD_SATURATION_STEP = 0.16;
const ANTD_SATURATION_STEP2 = 0.05;
const ANTD_BRIGHTNESS_STEP1 = 0.05;
const ANTD_BRIGHTNESS_STEP2 = 0.15;
const ANTD_LIGHT_COUNT = 5;
const ANTD_DARK_COUNT = 4;
/** 暗色主题下 10 阶对应的取色索引与混入背景的比例。 */
const ANTD_DARK_MAP = [
  { index: 7, amount: 15 },
  { index: 6, amount: 25 },
  { index: 5, amount: 30 },
  { index: 5, amount: 45 },
  { index: 5, amount: 65 },
  { index: 5, amount: 85 },
  { index: 4, amount: 90 },
  { index: 3, amount: 95 },
  { index: 2, amount: 97 },
  { index: 1, amount: 98 },
];
const ANTD_DARK_BG: Rgb = { r: 0x14, g: 0x14, b: 0x14 };

interface Hsv {
  h: number;
  s: number;
  v: number;
}

const round2 = (value: number) => Math.round(value * 100) / 100;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

function antdHue(hsv: Hsv, step: number, light: boolean): number {
  let hue: number;
  if (Math.round(hsv.h) >= 60 && Math.round(hsv.h) <= 240) {
    hue = light ? Math.round(hsv.h) - ANTD_HUE_STEP * step : Math.round(hsv.h) + ANTD_HUE_STEP * step;
  } else {
    hue = light ? Math.round(hsv.h) + ANTD_HUE_STEP * step : Math.round(hsv.h) - ANTD_HUE_STEP * step;
  }
  if (hue < 0) hue += 360;
  else if (hue >= 360) hue -= 360;
  return hue;
}

function antdSaturation(hsv: Hsv, step: number, light: boolean): number {
  // 灰色不改变饱和度
  if (hsv.h === 0 && hsv.s === 0) return hsv.s;
  let saturation = light
    ? hsv.s - ANTD_SATURATION_STEP * step
    : step === ANTD_DARK_COUNT
      ? hsv.s + ANTD_SATURATION_STEP
      : hsv.s + ANTD_SATURATION_STEP2 * step;
  saturation = Math.min(saturation, 1);
  // 第一格收敛到接近灰，避免出现荧光色
  if (light && step === ANTD_LIGHT_COUNT && saturation > 0.1) saturation = 0.1;
  saturation = Math.max(saturation, 0.06);
  return round2(saturation);
}

function antdValue(hsv: Hsv, step: number, light: boolean): number {
  const value = light ? hsv.v + ANTD_BRIGHTNESS_STEP1 * step : hsv.v - ANTD_BRIGHTNESS_STEP2 * step;
  return round2(clamp(value, 0, 1));
}

function mixRgb(from: Rgb, to: Rgb, amount: number): Rgb {
  return {
    r: Math.round(from.r + (to.r - from.r) * amount),
    g: Math.round(from.g + (to.g - from.g) * amount),
    b: Math.round(from.b + (to.b - from.b) * amount),
  };
}

function antdScale(input: string, theme: "light" | "dark"): string[] {
  const base = hexToRgb(input);
  if (!base) return [];
  const hsv = rgbToHsv(base);
  const patterns: Rgb[] = [];
  for (let step = ANTD_LIGHT_COUNT; step > 0; step -= 1) {
    const rgb = hsvToRgb({
      h: antdHue(hsv, step, true),
      s: antdSaturation(hsv, step, true),
      v: antdValue(hsv, step, true),
    });
    patterns.push({ r: Math.round(rgb.r), g: Math.round(rgb.g), b: Math.round(rgb.b) });
  }
  patterns.push(base);
  for (let step = 1; step <= ANTD_DARK_COUNT; step += 1) {
    const rgb = hsvToRgb({
      h: antdHue(hsv, step, false),
      s: antdSaturation(hsv, step, false),
      v: antdValue(hsv, step, false),
    });
    patterns.push({ r: Math.round(rgb.r), g: Math.round(rgb.g), b: Math.round(rgb.b) });
  }
  if (theme === "dark") {
    return ANTD_DARK_MAP.map(({ index, amount }) =>
      rgbToHex(mixRgb(ANTD_DARK_BG, patterns[index], amount / 100)));
  }
  return patterns.map(rgbToHex);
}

function hslToRgb(h: number, s: number, l: number): Rgb {
  const sn = s / 100;
  const ln = l / 100;
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const hp = h / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r = 0;
  let g = 0;
  let b = 0;
  if (hp < 1) [r, g, b] = [c, x, 0];
  else if (hp < 2) [r, g, b] = [x, c, 0];
  else if (hp < 3) [r, g, b] = [0, c, x];
  else if (hp < 4) [r, g, b] = [0, x, c];
  else if (hp < 5) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const m = ln - c / 2;
  return { r: Math.round((r + m) * 255), g: Math.round((g + m) * 255), b: Math.round((b + m) * 255) };
}

/** 由主色推导邻近色与对比色，并限制饱和度/亮度，避免直接照搬导致刺眼。 */
function uiPalette(input: string): { primary: string; adjacent: string; contrast: string } | null {
  const rgb = hexToRgb(input);
  if (!rgb) return null;
  const { h, s, l } = rgbToHsl(rgb);
  return {
    primary: rgbToHex(rgb),
    adjacent: rgbToHex(hslToRgb((h + 30) % 360, clamp(s, 45, 85), clamp(l, 38, 62))),
    contrast: rgbToHex(hslToRgb((h + 180) % 360, clamp(s, 45, 85), clamp(l, 40, 60))),
  };
}

/** 根据背景亮度选择黑/白文字，保证色块上的文字可读。 */
function readableText(input: string): string {
  const rgb = hexToRgb(input);
  if (!rgb) return "#FFFFFF";
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
  return luminance > 0.45 ? "#111111" : "#FFFFFF";
}

/** 一键复制用：把 10 阶色阶与 UI 搭配色输出为 CSS 变量。 */
function schemeCss(scale: string[], palette: { primary: string; adjacent: string; contrast: string }): string {
  return [
    "/* UI 配色：Ant Design 10 阶 + 邻近色/对比色 */",
    ":root {",
    `  --color-primary: ${palette.primary};`,
    ...scale.map((value, index) => `  --color-primary-${index + 1}: ${value};`),
    `  --color-adjacent: ${palette.adjacent};`,
    `  --color-contrast: ${palette.contrast};`,
    "}",
  ].join("\n");
}

export function ColorPickerPage() {
  const [rgb, setRgb] = useState<Rgb | null>(null);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [manual, setManual] = useState("");
  const [copied, setCopied] = useState<string | null>(null);
  const [scaleTheme, setScaleTheme] = useState<"light" | "dark">("light");
  const [prefs, setPrefs] = usePersist(colorHistoryStore);
  const colors = Array.isArray(prefs.colors) ? prefs.colors : [];

  const hex = rgb ? rgbToHex(rgb) : null;
  const hsl = rgb ? rgbToHsl(rgb) : null;
  const scale = useMemo(() => (hex ? antdScale(hex, scaleTheme) : []), [hex, scaleTheme]);
  const palette = useMemo(() => (hex ? uiPalette(hex) : null), [hex]);

  const applyHex = useCallback(
    (value: string) => {
      const parsed = hexToRgb(value);
      if (!parsed) return false;
      setRgb(parsed);
      const normalized = rgbToHex(parsed);
      setPrefs({ colors: [normalized, ...colors.filter((item) => item !== normalized)].slice(0, 16) });
      return true;
    },
    [colors, setPrefs],
  );

  /** 系统级取色：EyeDropper 能跨窗口取任意像素，不需要宿主截屏 */
  const pick = useCallback(async () => {
    const ctor = (window as unknown as { EyeDropper?: EyeDropperCtor }).EyeDropper;
    if (!ctor) {
      setError("当前 WebView 不支持 EyeDropper，下面可以手动输入 HEX");
      return;
    }
    setPicking(true);
    setError(null);
    try {
      const result = await new ctor().open();
      applyHex(result.sRGBHex);
    } catch (err) {
      const name = (err as { name?: string })?.name;
      if (name !== "AbortError") setError(`取色失败：${name ?? String(err)}`);
    } finally {
      setPicking(false);
    }
  }, [applyHex]);

  // 空格直接取色（焦点在输入框/按钮上时不抢）
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.code !== "Space" || event.repeat) return;
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "BUTTON") return;
      event.preventDefault();
      void pick();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pick]);

  const copy = async (key: string, value: string) => {
    if (await copyToClipboard(value)) {
      setCopied(key);
      window.setTimeout(() => setCopied((prev) => (prev === key ? null : prev)), 1200);
    }
  };

  const copyScheme = async () => {
    if (!palette || scale.length !== 10) return;
    await copy("scheme", schemeCss(scale, palette));
  };

  const rows = [
    { key: "hex", label: "HEX", value: hex ?? "" },
    { key: "rgb", label: "RGB", value: rgb ? `rgb(${rgb.r}, ${rgb.g}, ${rgb.b})` : "" },
    { key: "hsl", label: "HSL", value: hsl ? `hsl(${hsl.h}, ${hsl.s}%, ${hsl.l}%)` : "" },
    {
      key: "rgba",
      label: "RGBA",
      value: rgb ? `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 1)` : "",
    },
    { key: "css", label: "CSS 变量", value: hex ? `--color: ${hex};` : "" },
  ];

  return (
    <div className="page-scroll">
      <div className="page-container page-container--wide">
        <div className="page-head">
          <div>
            <p>系统级取样：点「开始取色」后鼠标移到任意窗口上单击，Esc 取消</p>
          </div>
          <button type="button" className="btn btn--primary" onClick={() => void pick()} disabled={picking}>
            <Pipette size={14} />
            {picking ? "取色中…" : "开始取色"}
            <kbd className="kbd">Space</kbd>
          </button>
        </div>

        {error ? <div className="inline-alert">{error}</div> : null}

        <div className="color-layout">
          <div className="color-main">
            <div className="color-grid">
          <div className="prop-card color-swatch-card">
            <div className="color-swatch" style={hex ? { background: hex } : undefined} data-empty={!hex || undefined} />
            <div className={`color-swatch__hex${hex ? " mono" : " is-empty"}`}>{hex ?? "尚未取色"}</div>
          </div>

          <div className="prop-card">
            <div className="prop-card__head">
              <span>颜色值</span>
              <span>点击右侧图标复制</span>
            </div>
            <table className="prop-table">
              <tbody>
                {rows.map((row) => (
                  <tr key={row.key}>
                    <th style={{ width: 96 }}>{row.label}</th>
                    <td>
                      <div className="prop-val-row">
                        <span className="mono" style={{ color: row.value ? "var(--text-1)" : "var(--text-3)" }}>
                          {row.value || "—"}
                        </span>
                        {row.value ? (
                          <button
                            type="button"
                            className="copy-mini"
                            title="复制"
                            onClick={() => void copy(row.key, row.value)}
                          >
                            {copied === row.key ? <Check size={12} /> : <Copy size={12} />}
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
                <tr>
                  <th>手动输入</th>
                  <td>
                    <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                      <input
                        className="form-input mono"
                        style={{ width: 120 }}
                        placeholder="#0A84FF"
                        value={manual}
                        onChange={(e) => setManual(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !applyHex(manual)) setError("HEX 格式不对，例： #0A84FF");
                        }}
                      />
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          if (!applyHex(manual)) setError("HEX 格式不对，例： #0A84FF");
                        }}
                      >
                        应用
                      </button>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <div className="prop-card">
          <div className="prop-card__head">
            <span>色阶（Ant Design）</span>
            <div className="color-scale__theme">
              <SegmentedControl
                label="色阶主题"
                value={scaleTheme}
                options={[
                  { value: "light", label: "浅色" },
                  { value: "dark", label: "深色" },
                ]}
                onChange={(value) => setScaleTheme(value)}
              />
            </div>
          </div>
          {scale.length ? (
            <div className="color-scale">
              {scale.map((step, index) => (
                <button
                  key={`${step}-${index}`}
                  type="button"
                  className={`color-scale__cell${index === 5 ? " is-base" : ""}`}
                  style={{ background: step, color: readableText(step) }}
                  title={`第 ${index + 1} 阶 · 点击载入 ${step}`}
                  onClick={() => applyHex(step)}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    void copy(`scale-${index}`, step);
                  }}
                >
                  <span className="color-scale__index">{index + 1}</span>
                  <span className="color-scale__hex mono">
                    {copied === `scale-${index}` ? "已复制" : step.slice(1)}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <div className="color-scale__empty">先取一个颜色，再生成 10 阶色阶</div>
          )}
        </div>

        <div className="prop-card">
          <div className="prop-card__head">
            <span>UI 配色</span>
            <span className="color-scheme-tools">
              <span className="color-scheme-tools__hint">色阶铺底 · 主色 + 邻近色 + 对比色</span>
              <button
                type="button"
                className="color-scheme-copy"
                disabled={!palette || scale.length !== 10}
                onClick={() => void copyScheme()}
                title="复制 CSS 变量：10 阶色阶 + 主色/邻近色/对比色"
              >
                {copied === "scheme" ? <Check size={12} /> : <Copy size={12} />}
                {copied === "scheme" ? "已复制" : "复制配色"}
              </button>
            </span>
          </div>
          {palette ? (
            <>
              <div className="ui-palette">
                {([
                  ["主色", palette.primary],
                  ["邻近色", palette.adjacent],
                  ["对比色", palette.contrast],
                ] as const).map(([role, value]) => (
                  <button
                    key={role}
                    type="button"
                    className="ui-palette__item"
                    title={`点击载入 ${value}`}
                    onClick={() => applyHex(value)}
                  >
                    <span className="ui-palette__chip" style={{ background: value }} />
                    <span className="ui-palette__role">{role}</span>
                    <span className="ui-palette__hex mono">{value}</span>
                  </button>
                ))}
              </div>
              {scale.length === 10 ? (
                <div className="ui-demo" style={{ background: scale[0], borderColor: scale[3] }}>
                  <div className="ui-demo__card" style={{ background: scale[1], borderColor: scale[3] }}>
                    <div className="ui-demo__head">
                      <span className="ui-demo__dot" style={{ background: scale[5] }} />
                      <span className="ui-demo__title" style={{ color: scale[9] }}>界面预览</span>
                      <span
                        className="ui-demo__badge"
                        style={{ background: palette.contrast, color: readableText(palette.contrast) }}
                      >
                        强调
                      </span>
                    </div>
                    <p className="ui-demo__desc" style={{ color: scale[7] }}>
                      色阶负责背景、卡片、描边与正文，主色和搭配色只用在操作与强调上。
                    </p>
                    <div className="ui-demo__row">
                      <span
                        className="ui-demo__button"
                        style={{ background: scale[5], color: readableText(scale[5]) }}
                      >
                        主按钮
                      </span>
                      <span
                        className="ui-demo__button ui-demo__button--ghost"
                        style={{ color: scale[9], borderColor: scale[3] }}
                      >
                        次按钮
                      </span>
                      <span
                        className="ui-demo__tag"
                        style={{ background: palette.adjacent, color: readableText(palette.adjacent) }}
                      >
                        标签
                      </span>
                      <span className="ui-demo__link" style={{ color: palette.contrast }}>
                        强调文字
                      </span>
                    </div>
                  </div>
                  <div className="ui-demo__legend" style={{ color: scale[7] }}>
                    <span>色阶 1 背景</span>
                    <span>色阶 2 卡片</span>
                    <span>色阶 4 描边</span>
                    <span>色阶 6 主色</span>
                    <span>色阶 10 正文</span>
                  </div>
                </div>
              ) : null}
            </>
          ) : (
            <div className="color-scale__empty">先取一个颜色，再生成 UI 配色</div>
          )}
        </div>

          </div>

          <aside className="color-side">
            <div className="prop-card">
              <div className="prop-card__head">
                <span>最近取色</span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              {colors.length}
              {colors.length > 0 ? (
                <button
                  type="button"
                  className="copy-mini"
                  style={{ opacity: 1 }}
                  title="清空历史"
                  onClick={() => setPrefs({ colors: [] })}
                >
                  <Trash2 size={12} />
                </button>
              ) : null}
            </span>
          </div>
          {colors.length === 0 ? (
            <div className="empty-state" style={{ padding: 22 }}>
              <span>还没有取过颜色</span>
            </div>
          ) : (
            <div className="color-history">
              {colors.map((item) => (
                <button
                  key={item}
                  type="button"
                  className={`color-chip${item === hex ? " is-active" : ""}`}
                  title={`${item} · 点击载入，右键复制`}
                  onClick={() => applyHex(item)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    void copy(`chip-${item}`, item);
                  }}
                >
                  <span className="color-chip__dot" style={{ background: item }} />
                  <span className="mono">{item}</span>
                  {copied === `chip-${item}` ? <Check size={11} /> : null}
                </button>
              ))}
            </div>
          )}
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
