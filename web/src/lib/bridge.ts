import type { AppInfo, SpyHoverPayload, SpyPickerState, WindowDetail, WindowTreeResponse } from "./types";

const CHANNEL = "devtools";

interface IpcResponse<T> {
  ok: boolean;
  result?: T;
  error?: string;
}

export function hasJadeBridge(): boolean {
  return typeof window !== "undefined" && typeof window.jade?.invoke === "function";
}

/** 原生文件对话框由 JadeView 前端 API 提供，旧 runtime 或浏览器预览时不存在 */
export function hasJadeDialog(): boolean {
  return typeof window !== "undefined" && typeof window.jade?.dialog?.showOpenDialog === "function";
}

export interface LocalFilePayload {
  name: string;
  mime: string;
  size: number;
  /** 纯 base64（无 data: 前缀） */
  data: string;
}

async function callHost<T>(action: string, params: Record<string, unknown> = {}, timeout = 15000): Promise<T> {
  if (!hasJadeBridge()) {
    throw new Error("未检测到 JadeView 运行环境，请通过 JadeView 桌面宿主启动应用。");
  }
  const raw = await window.jade!.invoke(CHANNEL, { action, ...params }, { timeout });
  let parsed: IpcResponse<T>;
  try {
    parsed = (typeof raw === "string" ? JSON.parse(raw) : raw) as IpcResponse<T>;
  } catch {
    throw new Error(`宿主返回了非 JSON 响应: ${String(raw).slice(0, 120)}`);
  }
  if (!parsed || typeof parsed !== "object" || !("ok" in parsed)) {
    throw new Error(`宿主响应格式异常: ${action}`);
  }
  if (!parsed.ok) {
    throw new Error(parsed.error || `IPC 调用失败: ${action}`);
  }
  return parsed.result as T;
}

export function subscribeHost<T>(eventType: string, handler: (payload: T) => void): () => void {
  if (!window.jade?.on) {
    return () => {};
  }
  return window.jade.on(eventType, (payload) => {
    try {
      const data = typeof payload === "string" ? (JSON.parse(payload) as T) : (payload as T);
      handler(data);
    } catch (error) {
      console.error(`[bridge] 解析事件 ${eventType} 失败`, error);
    }
  });
}

export const hostApi = {
  getAppInfo: () => callHost<AppInfo>("app.info"),
  setTheme: (theme: "light" | "dark" | "system") => callHost<{ theme: "light" | "dark" }>("app.theme", { theme }),
  setTopmost: (topmost: boolean) => callHost<{ topmost: boolean }>("app.topmost", { topmost }),
  openDevtools: () => callHost<boolean>("app.devtools"),
  writeClipboard: (text: string) => callHost<boolean>("app.clipboard", { text }, 5000),
  showNavMenu: (payload: { route: string; label: string }) =>
    callHost<boolean>("app.navMenu", payload, 5000),
  /** 弹出 JadeView 原生单选菜单；结果由 select-menu-result 事件按 requestId 回推 */
  showSelectMenu: (payload: {
    items: Array<{
      value: string;
      label: string;
      accelerator?: string;
      separator?: boolean;
      disabled?: boolean;
      checked?: boolean;
      /** 危险项：原生菜单用危险色绘制 */
      danger?: boolean;
      iconCodepoint?: number;
      /** 标记为子菜单（kind=1），子项用 parent 指回它的 value */
      submenu?: boolean;
      parent?: string;
    }>;
    selected?: string;
    /** select=radio 单选；menu=普通命令菜单（右键菜单用） */
    mode?: "select" | "menu";
    context?: Record<string, unknown>;
    requestId: string;
    x: number;
    y: number;
  }) => callHost<boolean>("app.selectMenu", payload, 5000),
  getWindowState: () => callHost<{ maximized: boolean }>("app.windowState", {}, 3000),
  windowAction: (op: "restore" | "minimize" | "maximize" | "close") =>
    callHost<boolean>("app.windowAction", { op }, 3000),
  focusTool: (route: string) => callHost<boolean>("app.toolFocus", { route }, 5000),
  setMaterial: (material: string) =>
    callHost<{ material: string }>("app.material", { material }, 5000),
  closeTool: (route: string) => callHost<boolean>("app.toolClose", { route }, 5000),
  /** 读取用户在原生对话框里选中的本地文件（宿主侧有大小上限） */
  readFileBase64: (path: string, maxBytes?: number) =>
    callHost<LocalFilePayload>("file.readBase64", { path, maxBytes }, 30000),
  /** 把 base64 写到用户在原生保存对话框里选的路径 */
  writeFileBase64: (path: string, data: string) =>
    callHost<{ path: string; size: number }>("file.writeBase64", { path, data }, 30000),
  /** 批量把 base64 文件写入指定目录（用于图标包多尺寸导出） */
  writeFileBatch: (dir: string, files: Array<{ relPath: string; data: string }>) =>
    callHost<{ dir: string; count: number }>("file.writeBatch", { dir, files }, 30000),
  /** 发起 NTP 查询（宿主后台线程执行），结果由 ntp-result 事件按 requestId 回推 */
  getNtpTime: (server: string, requestId: string) =>
    callHost<{ started: boolean; requestId: string }>("time.ntp", { server, requestId }, 5000),

  getWindowTree: (includeHidden: boolean) => callHost<WindowTreeResponse>("spy.tree", { includeHidden }, 20000),
  inspectWindow: (hwnd: number | string) => callHost<WindowDetail>("spy.inspect", { hwnd }),
  startPicker: (opts: {
    mode: "drag" | "click";
    hideSelf: boolean;
    includeHidden: boolean;
    ignoreSelf: boolean;
  }) => callHost<{ active: boolean; mode: string }>("spy.start_picker", opts),
  stopPicker: () => callHost<boolean>("spy.stop_picker"),
  getPickerState: () => callHost<{ active: boolean }>("spy.picker_state"),
  performWindowAction: (hwnd: number, subAction: string, params: Record<string, unknown> = {}) =>
    callHost<unknown>("spy.action", { hwnd, subAction, params }),
  getCursorStatus: () =>
    callHost<{ x: number; y: number; hwnd: number; hwndHex: string; className: string; title: string }>("spy.cursor"),

  onSpyHover: (cb: (data: SpyHoverPayload) => void) => subscribeHost<SpyHoverPayload>("spy-hover", cb),
  onSpyPicked: (cb: (data: { hwnd: number; detail: WindowDetail }) => void) =>
    subscribeHost<{ hwnd: number; detail: WindowDetail }>("spy-picked", cb),
  onSpyCancelled: (cb: (data: { reason: string }) => void) =>
    subscribeHost<{ reason: string }>("spy-cancelled", cb),
  onPickerState: (cb: (data: SpyPickerState) => void) => subscribeHost<SpyPickerState>("spy-picker-state", cb),
  onNavOpen: (cb: (data: { route: string }) => void) => subscribeHost<{ route: string }>("nav-open", cb),
  onMaterialChanged: (cb: (data: { material?: string }) => void) =>
    subscribeHost<{ material?: string }>("material-changed", cb),
  onThemeChanged: (cb: (data: { pref: "light" | "dark" | "system"; theme: "light" | "dark" }) => void) =>
    subscribeHost<{ pref: "light" | "dark" | "system"; theme: "light" | "dark" }>("theme-changed", cb),
  onStandaloneState: (cb: (data: { routes?: string[] }) => void) =>
    subscribeHost<{ routes?: string[] }>("standalone-state", cb),
  onNtpResult: (
    cb: (data: { requestId: string; ok: boolean; utcMs?: number; server?: string; error?: string }) => void,
  ) => subscribeHost<{ requestId: string; ok: boolean; utcMs?: number; server?: string; error?: string }>("ntp-result", cb),
  onSelectMenuResult: (cb: (data: { requestId: string; value: string } & Record<string, unknown>) => void) =>
    subscribeHost<{ requestId: string; value: string } & Record<string, unknown>>("select-menu-result", cb),
};
