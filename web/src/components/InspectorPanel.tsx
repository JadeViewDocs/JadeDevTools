import {
  AppWindow,
  Check,
  Copy,
  Crosshair,
  Eye,
  EyeOff,
  FolderOpen,
  Layers,
  Pencil,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { SegmentedControl } from "./SegmentedControl";
import { hostApi } from "../lib/bridge";
import { copyToClipboard } from "../lib/clipboard";
import type { WindowDetail, WindowRef } from "../lib/types";

type InspectorTab = "general" | "styles" | "class" | "relations" | "actions";

interface InspectorPanelProps {
  detail: WindowDetail | null;
  preferHex: boolean;
  onJumpHwnd: (hwnd: number) => void;
  onRefreshCurrent: () => void;
  onToast: (msg: string) => void;
}

interface InlineEditProps {
  /** 非编辑态展示内容 */
  display: ReactNode;
  /** 进入编辑态时的初始值（每次点铅笔都重新取） */
  values: string[];
  /** 每个输入框左侧的前缀，如 X / Y / W / H */
  labels?: string[];
  /** 返回 false 表示校验失败，保持编辑态 */
  onApply: (values: string[]) => boolean | void;
  /** 只读态额外操作（复制等），显示在铅笔左侧 */
  extra?: ReactNode;
}

/** 样式位标签：点一下就复制标志名（粘到代码里最常见） */
function FlagPill({
  name,
  value,
  copied,
  onCopy,
}: {
  name: string;
  value?: string;
  copied: boolean;
  onCopy: () => void;
}) {
  return (
    <button
      type="button"
      className={`flag-pill${copied ? " is-copied" : ""}`}
      onClick={onCopy}
      title={`点击复制 ${name}`}
    >
      <span>{name}</span>
      {copied ? <Check size={11} /> : value ? <span className="flag-pill__val">{value}</span> : null}
    </button>
  );
}

/** 属性表里的内联编辑：默认只读 + 悬停出现铅笔，回车应用、Esc 取消。 */
function InlineEdit({ display, values, labels, onApply, extra }: InlineEditProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string[]>(values);
  const firstInput = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (editing) {
      firstInput.current?.focus();
      firstInput.current?.select();
    }
  }, [editing]);

  const begin = () => {
    setDraft(values);
    setEditing(true);
  };

  const apply = () => {
    if (onApply(draft) !== false) setEditing(false);
  };

  if (!editing) {
    return (
      <div className="prop-val-row">
        <div className="prop-value">{display}</div>
        <span className="prop-row-actions">
          {extra}
          <button type="button" className="copy-mini is-edit" onClick={begin} title="编辑">
            <Pencil size={12} />
          </button>
        </span>
      </div>
    );
  }

  const fields = labels ?? values.map(() => "");

  return (
    <div className="inline-edit">
      {fields.map((label, index) => (
        <label key={`${label}-${index}`} className="inline-edit__field">
          {label ? <span className="inline-edit__label">{label}</span> : null}
          <input
            ref={index === 0 ? firstInput : undefined}
            className="form-input mono"
            style={{ width: 74 }}
            value={draft[index] ?? ""}
            onChange={(e) => {
              const next = [...draft];
              next[index] = e.target.value;
              setDraft(next);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") apply();
              else if (e.key === "Escape") setEditing(false);
            }}
          />
        </label>
      ))}
      <button type="button" className="btn btn--primary" style={{ height: 26 }} onClick={apply}>
        <Check size={12} />
        应用
      </button>
      <button type="button" className="copy-mini" style={{ opacity: 1 }} onClick={() => setEditing(false)} title="取消">
        <X size={12} />
      </button>
    </div>
  );
}


export function InspectorPanel({
  detail,
  preferHex,
  onJumpHwnd,
  onRefreshCurrent,
  onToast,
}: InspectorPanelProps) {
  const [tab, setTab] = useState<InspectorTab>("general");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [msgDraft, setMsgDraft] = useState({ message: "0x0010", wParam: "0", lParam: "0", post: false });
  const [msgResult, setMsgResult] = useState<string | null>(null);

  useEffect(() => {
    if (detail) setMsgResult(null);
  }, [detail]);

  const copyText = async (key: string, text: string) => {
    if (!(await copyToClipboard(text))) {
      onToast("复制失败");
      return;
    }
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1200);
  };

  const runAction = async (subAction: string, params: Record<string, unknown> = {}, feedback?: string) => {
    if (!detail) return;
    try {
      const res = await hostApi.performWindowAction(detail.hwnd, subAction, params);
      if (subAction === "send_message") {
        setMsgResult(JSON.stringify(res));
      }
      if (subAction === "highlight" && res && typeof res === "object") {
        const state = res as { foreground?: boolean; broughtToFront?: boolean };
        if (state.broughtToFront) onToast("窗口原本不在前台，已置前并高亮闪烁");
        else if (state.foreground) onToast("窗口已在前台，正在高亮闪烁");
        else onToast(feedback ?? "已闪烁高亮窗口边框");
        return; // highlight 不需要刷新详情
      }
      if (feedback) onToast(feedback);
      if (subAction !== "highlight" && subAction !== "open_process_dir") {
        setTimeout(onRefreshCurrent, 80);
      }
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error));
    }
  };

  if (!detail) {
    return (
      <div className="empty-state">
        <Crosshair size={36} strokeWidth={1.4} style={{ opacity: 0.45 }} />
        <div style={{ fontWeight: 600, fontSize: 14, color: "var(--text-1)" }}>
          按住顶部「拖动探测」到任意窗口，或在左侧窗口树中选择节点
        </div>
        <div style={{ fontSize: 12, maxWidth: 420 }}>
          支持 WinSpy++ 深度子控件穿透探测、实时高亮边框、窗口样式/扩展样式位解析、类信息、窗口属性及消息调试。
        </div>
      </div>
    );
  }

  const fmtId = (dec: number, hex: string) => (preferHex ? `${hex} (${dec})` : `${dec} (${hex})`);

  /** 属性表内联编辑位置/尺寸：只改传进来的那两项，其余沿用当前值 */
  const applyRect = (xy: string[], wh: string[]): boolean => {
    const nums = [...xy, ...wh].map((value) => Number.parseInt(value.trim(), 10));
    if (nums.some((value) => Number.isNaN(value))) {
      onToast("坐标和尺寸必须是整数");
      return false;
    }
    const [x, y, width, height] = nums;
    if (width <= 0 || height <= 0) {
      onToast("宽高必须大于 0");
      return false;
    }
    void runAction("set_rect", { x, y, width, height }, "已应用新的位置/尺寸");
    return true;
  };

  const renderHwndLink = (hwnd: number, hwndHex: string) => {
    if (!hwnd) return <span style={{ color: "var(--text-3)" }}>0 (无)</span>;
    return (
      <button type="button" className="link-hwnd" onClick={() => onJumpHwnd(hwnd)} title="点击跳转到该窗口">
        {preferHex ? `${hwndHex} (${hwnd})` : `${hwnd} (${hwndHex})`}
      </button>
    );
  };

  /** 窗口链节点：角色徽标 + 句柄 + 类名 + 标题，当前窗口用主题色突出。 */
  const renderChainNode = (role: string, ref: WindowRef, tone?: "self" | "child") => (
    <div className={`rel-node${tone === "self" ? " rel-node--self" : tone === "child" ? " rel-node--child" : ""}`}>
      <span className="rel-node__role">{role}</span>
      <span className="rel-node__body">
        {renderHwndLink(ref.hwnd, ref.hwndHex)}
        <span className="mono rel-node__class">{ref.className}</span>
        {ref.title ? <span className="rel-node__title">“{ref.title}”</span> : null}
        {!ref.visible ? <span className="badge badge--warn">隐藏</span> : null}
        {ref.rect ? <span className="mono rel-node__rect">{ref.rect.width}×{ref.rect.height}</span> : null}
      </span>
    </div>
  );

  /** 同级窗口卡片：上一/下一兄弟围绕当前窗口，缺失时用虚线占位。 */
  const renderSibling = (label: string, ref: WindowRef | null) => (
    <div className={`rel-sib${ref ? "" : " rel-sib--empty"}`}>
      <span className="rel-sib__dir">{label}</span>
      {ref ? (
        <span className="rel-sib__body">
          {renderHwndLink(ref.hwnd, ref.hwndHex)}
          <span className="mono rel-sib__class">{ref.className}</span>
          {ref.title ? <span className="rel-sib__title">“{ref.title}”</span> : null}
        </span>
      ) : (
        <span className="rel-sib__none">无</span>
      )}
    </div>
  );

  const CopyBtn = ({ id, value }: { id: string; value: string }) => (
    <button type="button" className="copy-mini" onClick={() => void copyText(id, value)} title="复制">
      {copiedKey === id ? <Check size={12} color="var(--success)" /> : <Copy size={12} />}
    </button>
  );

  return (
    <div className="inspector-shell">
      <div className="inspector-hero">
        <div className="inspector-hero__icon">
          {detail.icon ? <img src={detail.icon} alt="" /> : <AppWindow size={18} color="var(--text-2)" />}
        </div>
        <div className="inspector-hero__meta">
          <div className="inspector-hero__title">
            {detail.title || detail.controlText || detail.className || "(无标题窗口)"}
          </div>
          <div className="inspector-hero__sub">
            <span className="badge badge--accent mono">{fmtId(detail.hwnd, detail.hwndHex)}</span>
            <span className="badge mono">{detail.className}</span>
            <span className={`badge ${detail.isVisible ? "badge--success" : "badge--warn"}`}>
              {detail.isVisible ? "可见" : "隐藏"}
            </span>
            {!detail.isEnabled ? <span className="badge badge--danger">已禁用</span> : null}
            {detail.isTopmost ? <span className="badge badge--accent">置顶</span> : null}
            {detail.isHung ? <span className="badge badge--danger">未响应</span> : null}
            <span className="badge">{detail.isUnicode ? "Unicode" : "ANSI"} · {detail.dpi} DPI</span>
          </div>
        </div>
        <div style={{ display: "flex", gap: 6, flex: "none" }}>
          <button type="button" className="btn" onClick={() => void runAction("highlight", {}, "已闪烁高亮窗口边框")}>
            <Sparkles size={13} />
            高亮闪烁
          </button>
          <button type="button" className="btn" onClick={onRefreshCurrent}>
            <RefreshCw size={13} />
            刷新
          </button>
        </div>
      </div>

      <SegmentedControl
        className="inspector-tabs"
        role="tablist"
        label="属性页签"
        value={tab}
        options={[
          { value: "general", label: "常规属性", title: "General" },
          { value: "styles", label: "样式位", title: "Styles" },
          { value: "class", label: "窗口类", title: "Class" },
          { value: "relations", label: `层级关系 (${detail.relations.children.length})`, title: "Relations" },
          { value: "actions", label: "控制与消息", title: "Control & Messages" },
        ]}
        onChange={(id) => setTab(id)}
      />

      <div className="inspector-content">
        {tab === "general" ? (
          <>
            <div className="prop-card">
              <div className="prop-card__head">
                <span>核心标识与句柄</span>
                <span className="mono" style={{ fontWeight: 400 }}>{detail.controlType}</span>
              </div>
              <table className="prop-table">
                <tbody>
                  <tr>
                    <th>窗口句柄 (HWND)</th>
                    <td>
                      <div className="prop-val-row">
                        <span className="mono">{fmtId(detail.hwnd, detail.hwndHex)}</span>
                        <CopyBtn id="hwnd" value={preferHex ? detail.hwndHex : String(detail.hwnd)} />
                      </div>
                    </td>
                  </tr>
                  <tr>
                    <th>父句柄 (Parent)</th>
                    <td>{renderHwndLink(detail.parentHwnd, detail.parentHwndHex)}</td>
                  </tr>
                  <tr>
                    <th>顶级句柄 (Root)</th>
                    <td>{renderHwndLink(detail.rootHwnd, detail.rootHwndHex)}</td>
                  </tr>
                  <tr>
                    <th>窗口标题</th>
                    <td>
                      <InlineEdit
                        display={detail.title || <span style={{ color: "var(--text-3)" }}>(空)</span>}
                        values={[detail.title]}
                        extra={detail.title ? <CopyBtn id="title" value={detail.title} /> : null}
                        onApply={(values) => {
                          void runAction("set_title", { title: values[0] ?? "" }, "已更新窗口标题");
                        }}
                      />
                    </td>
                  </tr>
                  <tr>
                    <th>窗口类名</th>
                    <td>
                      <div className="prop-val-row">
                        <span className="mono">{detail.className}</span>
                        <CopyBtn id="cls" value={detail.className} />
                      </div>
                    </td>
                  </tr>
                  <tr>
                    <th>控件类型</th>
                    <td>{detail.controlType}</td>
                  </tr>
                  <tr>
                    <th>控件内容 (WM_GETTEXT)</th>
                    <td>
                      <div className="prop-val-row">
                        <span>{detail.controlText || <span style={{ color: "var(--text-3)" }}>(空)</span>}</span>
                        {detail.controlText ? <CopyBtn id="ctrlText" value={detail.controlText} /> : null}
                      </div>
                    </td>
                  </tr>
                  <tr>
                    <th>控件 ID (GWLP_ID)</th>
                    <td className="mono">{detail.controlId} ({detail.controlIdHex})</td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div className="prop-card">
              <div className="prop-card__head">坐标尺寸与进程信息</div>
              <table className="prop-table">
                <tbody>
                  <tr>
                    <th>屏幕位置</th>
                    <td>
                      <InlineEdit
                        display={
                          <span className="mono">
                            左: {detail.windowRect.left}  顶: {detail.windowRect.top}  右: {detail.windowRect.right}  底: {detail.windowRect.bottom}
                          </span>
                        }
                        values={[String(detail.windowRect.left), String(detail.windowRect.top)]}
                        labels={["X", "Y"]}
                        onApply={(values) =>
                          applyRect(values, [String(detail.windowRect.width), String(detail.windowRect.height)])
                        }
                      />
                    </td>
                  </tr>
                  <tr>
                    <th>相对位置</th>
                    <td className="mono">
                      左: {detail.relativeRect.left}  顶: {detail.relativeRect.top}
                    </td>
                  </tr>
                  <tr>
                    <th>窗口大小</th>
                    <td>
                      <InlineEdit
                        display={
                          <span className="mono">
                            宽: {detail.windowRect.width}  高: {detail.windowRect.height}
                          </span>
                        }
                        values={[String(detail.windowRect.width), String(detail.windowRect.height)]}
                        labels={["W", "H"]}
                        onApply={(values) =>
                          applyRect([String(detail.windowRect.left), String(detail.windowRect.top)], values)
                        }
                      />
                    </td>
                  </tr>
                  <tr>
                    <th>客户区大小</th>
                    <td className="mono">
                      宽: {detail.clientRect.width}  高: {detail.clientRect.height}
                    </td>
                  </tr>
                  {detail.extendedFrameRect ? (
                    <tr>
                      <th>DWM 扩展边框</th>
                      <td className="mono">
                        ({detail.extendedFrameRect.left}, {detail.extendedFrameRect.top}) {detail.extendedFrameRect.width}×{detail.extendedFrameRect.height}
                      </td>
                    </tr>
                  ) : null}
                  <tr>
                    <th>线程 ID (TID)</th>
                    <td className="mono">{detail.tid}</td>
                  </tr>
                  <tr>
                    <th>进程 ID (PID)</th>
                    <td className="mono">{detail.pid} ({detail.processName})</td>
                  </tr>
                  <tr>
                    <th>进程路径</th>
                    <td>
                      <div className="prop-val-row">
                        <span className="mono" style={{ fontSize: 11.5 }}>{detail.processPath || "(无权限读取)"}</span>
                        <span style={{ display: "inline-flex", gap: 4 }}>
                          {detail.processPath ? <CopyBtn id="proc" value={detail.processPath} /> : null}
                          {detail.processPath ? (
                            <button
                              type="button"
                              className="copy-mini"
                              onClick={() => void runAction("open_process_dir")}
                              title="在资源管理器中定位"
                            >
                              <FolderOpen size={12} />
                            </button>
                          ) : null}
                        </span>
                      </div>
                    </td>
                  </tr>
                  <tr>
                    <th>鼠标位置-相对窗口</th>
                    <td className="mono">横: {detail.cursorRelative.x}  纵: {detail.cursorRelative.y}</td>
                  </tr>
                  <tr>
                    <th>鼠标位置-相对屏幕</th>
                    <td className="mono">横: {detail.cursorScreen.x}  纵: {detail.cursorScreen.y}</td>
                  </tr>
                  <tr>
                    <th>窗口风格 / 扩展风格</th>
                    <td className="mono">
                      {detail.styleHex} ({detail.style})  /  {detail.exStyleHex} ({detail.exStyle})
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </>
        ) : null}

        {tab === "styles" ? (
          <>
            <div className="prop-card">
              <div className="prop-card__head">
                <span>窗口样式 (GWL_STYLE)</span>
                <span className="mono">{detail.styleHex} ({detail.style})</span>
              </div>
              <div className="flags-grid">
                {detail.styleFlags.length === 0 ? (
                  <span style={{ color: "var(--text-3)" }}>无常规 WS_* 标志位</span>
                ) : (
                  detail.styleFlags.map((flag) => (
                    <FlagPill
                      key={flag.name}
                      name={flag.name}
                      value={flag.value}
                      copied={copiedKey === `flag:${flag.name}`}
                      onCopy={() => void copyText(`flag:${flag.name}`, flag.name)}
                    />
                  ))
                )}
              </div>
              {detail.controlStyleFlags.length > 0 ? (
                <>
                  <div className="prop-card__head" style={{ borderTop: "1px solid var(--border-hairline)" }}>
                    <span>控件专用样式 ({detail.className})</span>
                  </div>
                  <div className="flags-grid">
                    {detail.controlStyleFlags.map((flag) => (
                      <FlagPill
                        key={flag.name}
                        name={flag.name}
                        value={flag.value}
                        copied={copiedKey === `flag:${flag.name}`}
                        onCopy={() => void copyText(`flag:${flag.name}`, flag.name)}
                      />
                    ))}
                  </div>
                </>
              ) : null}
            </div>

            <div className="prop-card">
              <div className="prop-card__head">
                <span>扩展样式 (GWL_EXSTYLE)</span>
                <span className="mono">{detail.exStyleHex} ({detail.exStyle})</span>
              </div>
              <div className="flags-grid">
                {detail.exStyleFlags.length === 0 ? (
                  <span style={{ color: "var(--text-3)" }}>无 WS_EX_* 扩展标志位</span>
                ) : (
                  detail.exStyleFlags.map((flag) => (
                    <FlagPill
                      key={flag.name}
                      name={flag.name}
                      value={flag.value}
                      copied={copiedKey === `flag:${flag.name}`}
                      onCopy={() => void copyText(`flag:${flag.name}`, flag.name)}
                    />
                  ))
                )}
              </div>
            </div>
          </>
        ) : null}

        {tab === "class" ? (
          <div className="prop-card">
            <div className="prop-card__head">窗口类信息 (WNDCLASSEX)</div>
            <table className="prop-table">
              <tbody>
                <tr>
                  <th>类名 (ClassName)</th>
                  <td className="mono">{detail.classInfo.className}</td>
                </tr>
                <tr>
                  <th>真实类名 (RealClass)</th>
                  <td className="mono">{detail.classInfo.realClassName}</td>
                </tr>
                <tr>
                  <th>类原子 (GCW_ATOM)</th>
                  <td className="mono">{detail.classInfo.atom}</td>
                </tr>
                <tr>
                  <th>类样式 (GCL_STYLE)</th>
                  <td>
                    <div className="mono" style={{ marginBottom: 6 }}>{detail.classInfo.styleHex}</div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                      {detail.classInfo.styleFlags.map((flag) => (
                        <FlagPill
                          key={flag.name}
                          name={flag.name}
                          copied={copiedKey === `flag:${flag.name}`}
                          onCopy={() => void copyText(`flag:${flag.name}`, flag.name)}
                        />
                      ))}
                    </div>
                  </td>
                </tr>
                <tr>
                  <th>窗口过程 (WNDPROC)</th>
                  <td className="mono">{detail.wndProc}</td>
                </tr>
                <tr>
                  <th>实例句柄 (HINSTANCE)</th>
                  <td className="mono">{detail.hInstance}</td>
                </tr>
                <tr>
                  <th>UserData (GWLP_USERDATA)</th>
                  <td className="mono">{detail.userData}</td>
                </tr>
                <tr>
                  <th>类/窗口额外字节</th>
                  <td className="mono">
                    cbClsExtra: {detail.classInfo.cbClsExtra}  ·  cbWndExtra: {detail.classInfo.cbWndExtra}
                  </td>
                </tr>
                <tr>
                  <th>图标 / 光标 / 画刷</th>
                  <td className="mono">
                    hIcon={detail.classInfo.hIcon}  hIconSm={detail.classInfo.hIconSm}  hCursor={detail.classInfo.hCursor}  hbrBg={detail.classInfo.hbrBackground}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        ) : null}

        {tab === "relations" ? (
          <>
            <div className="prop-card">
              <div className="prop-card__head">
                <span>窗口链关系</span>
                <span>{detail.relations.parent ? "子窗口" : "顶层窗口"}</span>
              </div>
              <div className="rel-chain">
                <div className="rel-chain__stack">
                  {detail.relations.root && detail.relations.root.hwnd !== detail.hwnd
                    ? renderChainNode(
                        detail.relations.parent?.hwnd === detail.relations.root.hwnd
                          ? "顶层根 · 父窗口"
                          : "顶层根",
                        detail.relations.root,
                      )
                    : null}
                  {detail.relations.parent &&
                  detail.relations.parent.hwnd !== detail.hwnd &&
                  detail.relations.parent.hwnd !== detail.relations.root?.hwnd
                    ? renderChainNode("父窗口", detail.relations.parent)
                    : null}
                  {renderChainNode("当前窗口", {
                    hwnd: detail.hwnd,
                    hwndHex: detail.hwndHex,
                    className: detail.className,
                    title: detail.title,
                    visible: detail.isVisible,
                  }, "self")}
                  {detail.relations.children.length > 0
                    ? renderChainNode("首个子窗口", detail.relations.children[0], "child")
                    : null}
                  {detail.relations.children.length > 1 ? (
                    <div className="rel-chain__more">
                      另有 {detail.relations.children.length - 1} 个直接子窗口，见下方列表
                    </div>
                  ) : null}
                </div>

                <div className="rel-siblings">
                  <div className="rel-siblings__head">同级窗口</div>
                  <div className="rel-siblings__row">
                    {renderSibling("← 上一兄弟", detail.relations.prevSibling)}
                    <div className="rel-sib rel-sib--self">
                      <span className="rel-sib__dir">当前</span>
                      <span className="rel-sib__body">
                        <span className="mono">{fmtId(detail.hwnd, detail.hwndHex)}</span>
                        <span className="mono rel-sib__class">{detail.className}</span>
                      </span>
                    </div>
                    {renderSibling("下一兄弟 →", detail.relations.nextSibling)}
                  </div>
                </div>

                <div className="rel-owner">
                  <span className="rel-owner__label">所有者</span>
                  {detail.relations.owner ? (
                    <span className="rel-owner__body">
                      {renderHwndLink(detail.relations.owner.hwnd, detail.relations.owner.hwndHex)}
                      <span className="mono rel-owner__class">{detail.relations.owner.className}</span>
                      {detail.relations.owner.title
                        ? <span className="rel-owner__title">“{detail.relations.owner.title}”</span>
                        : null}
                    </span>
                  ) : (
                    <span className="rel-owner__none">无</span>
                  )}
                </div>
              </div>
            </div>

            <div className="prop-card">
              <div className="prop-card__head">
                <span>直接子窗口</span>
                <span>{detail.relations.children.length} 个</span>
              </div>
              {detail.relations.children.length === 0 ? (
                <div className="rel-empty">当前窗口没有直接子窗口</div>
              ) : (
                <div className="rel-child-list">
                  {detail.relations.children.map((child, index) =>
                    renderChainNode(`子 ${index + 1}`, child, "child"))}
                </div>
              )}
            </div>
          </>
        ) : null}

        {tab === "actions" ? (
          <>
            <div className="prop-card">
              <div className="prop-card__head">窗口状态控制与修改</div>
              <div style={{ padding: 14, display: "flex", flexDirection: "column", gap: 12 }}>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  <button type="button" className="btn" onClick={() => void runAction(detail.isVisible ? "hide" : "show", {}, detail.isVisible ? "已隐藏窗口" : "已显示窗口")}>
                    {detail.isVisible ? <EyeOff size={13} /> : <Eye size={13} />}
                    {detail.isVisible ? "隐藏窗口" : "显示窗口"}
                  </button>
                  <button type="button" className="btn" onClick={() => void runAction("enable", { enabled: !detail.isEnabled })}>
                    {detail.isEnabled ? "禁用控件" : "启用控件"}
                  </button>
                  <button type="button" className="btn" onClick={() => void runAction("topmost", { topmost: !detail.isTopmost })}>
                    <Layers size={13} />
                    {detail.isTopmost ? "取消置顶" : "设为置顶"}
                  </button>
                  <button type="button" className="btn" onClick={() => void runAction("bring_to_front")}>置前激活</button>
                  <button type="button" className="btn" onClick={() => void runAction("minimize")}>最小化</button>
                  <button type="button" className="btn" onClick={() => void runAction("maximize")}>最大化</button>
                  <button type="button" className="btn" onClick={() => void runAction("restore")}>还原</button>
                  <button type="button" className="btn btn--danger" onClick={() => void runAction("close", {}, "已发送 WM_CLOSE")}>
                    <Trash2 size={13} />
                    关闭 (WM_CLOSE)
                  </button>
                </div>

                <div className="hint-row">
                  窗口标题、屏幕位置、窗口大小已移到「常规属性」表内 —— 鼠标移到对应行，点铅笔即可直接改（回车应用，Esc 取消）。
                </div>
              </div>
            </div>

            <div className="prop-card">
              <div className="prop-card__head">发送消息 (SendMessage / PostMessage)</div>
              <div style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <input
                    className="form-input mono"
                    style={{ width: 110 }}
                    value={msgDraft.message}
                    onChange={(e) => setMsgDraft((p) => ({ ...p, message: e.target.value }))}
                    placeholder="Msg (0x0010)"
                    title="消息 ID，如 0x0010 (WM_CLOSE) 或 0x00F5 (BM_CLICK)"
                  />
                  <input
                    className="form-input mono"
                    style={{ width: 100 }}
                    value={msgDraft.wParam}
                    onChange={(e) => setMsgDraft((p) => ({ ...p, wParam: e.target.value }))}
                    placeholder="wParam"
                  />
                  <input
                    className="form-input mono"
                    style={{ width: 100 }}
                    value={msgDraft.lParam}
                    onChange={(e) => setMsgDraft((p) => ({ ...p, lParam: e.target.value }))}
                    placeholder="lParam"
                  />
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12 }}>
                    <input
                      type="checkbox"
                      checked={msgDraft.post}
                      onChange={(e) => setMsgDraft((p) => ({ ...p, post: e.target.checked }))}
                    />
                    PostMessage (异步)
                  </label>
                  <button
                    type="button"
                    className="btn btn--primary"
                    onClick={() => void runAction("send_message", msgDraft, "消息已发送")}
                  >
                    <Send size={12.5} />
                    发送
                  </button>
                </div>
                {msgResult ? (
                  <div className="mono" style={{ fontSize: 11.5, color: "var(--accent-text)" }}>
                    返回结果: {msgResult}
                  </div>
                ) : null}
              </div>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
