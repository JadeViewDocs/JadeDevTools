export interface RectInfo {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface FlagEntry {
  name: string;
  value: string;
}

export interface WindowRef {
  hwnd: number;
  hwndHex: string;
  className: string;
  title: string;
  visible: boolean;
  rect?: RectInfo;
}

export interface WindowTreeNode {
  hwnd: number;
  hwndHex: string;
  className: string;
  /** 控件类型标识（button/edit/listview…），前端据此选图标 */
  kind: string;
  title: string;
  visible: boolean;
  enabled: boolean;
  pid: number;
  tid: number;
  processName: string;
  /** 顶层窗口带上进程 exe 路径，图标从 WindowTreeResponse.icons 里取 */
  iconKey: string;
  cloaked?: boolean;
  isSelf?: boolean;
  children: WindowTreeNode[];
}

export interface WindowTreeResponse {
  windows: WindowTreeNode[];
  totalCount: number;
  topLevelCount: number;
  /** exe 路径 → BMP data URL */
  icons: Record<string, string>;
  selfPid: number;
}

export interface SpyPickerState {
  active: boolean;
  mode?: "drag" | "click";
  reason?: string;
}

export interface WindowDetail {
  hwnd: number;
  hwndHex: string;
  title: string;
  controlText: string;
  className: string;
  realClassName: string;
  controlType: string;
  controlId: number;
  controlIdHex: string;
  parentHwnd: number;
  parentHwndHex: string;
  rootHwnd: number;
  rootHwndHex: string;
  rootOwnerHwnd: number;
  rootOwnerHwndHex: string;
  ownerHwnd: number;
  ownerHwndHex: string;
  windowRect: RectInfo;
  clientRect: RectInfo;
  relativeRect: RectInfo;
  extendedFrameRect: RectInfo | null;
  tid: number;
  pid: number;
  processName: string;
  processPath: string;
  icon: string | null;
  cursorScreen: { x: number; y: number };
  cursorRelative: { x: number; y: number };
  dpi: number;
  isUnicode: boolean;
  isVisible: boolean;
  isEnabled: boolean;
  isZoomed: boolean;
  isIconic: boolean;
  isHung: boolean;
  isTopmost: boolean;
  cloaked: boolean;
  wndProc: string;
  hInstance: string;
  userData: string;
  style: number;
  styleHex: string;
  exStyle: number;
  exStyleHex: string;
  styleFlags: FlagEntry[];
  controlStyleFlags: FlagEntry[];
  exStyleFlags: FlagEntry[];
  classInfo: {
    className: string;
    realClassName: string;
    atom: string;
    style: number;
    styleHex: string;
    styleFlags: FlagEntry[];
    cbClsExtra: number;
    cbWndExtra: number;
    hInstance: string;
    hIcon: string;
    hIconSm: string;
    hCursor: string;
    hbrBackground: string;
  };
  relations: {
    parent: WindowRef | null;
    owner: WindowRef | null;
    root: WindowRef | null;
    firstChild: WindowRef | null;
    prevSibling: WindowRef | null;
    nextSibling: WindowRef | null;
    children: WindowRef[];
  };
}

export interface SpyHoverPayload {
  hwnd: number;
  hwndHex: string;
  className: string;
  title: string;
  pid: number;
  tid: number;
  processName: string;
  rect: RectInfo;
  cursor: { x: number; y: number };
}

export interface AppInfo {
  /** 当前背景材质：default / mica / acrylic */
  material?: string;
  /** runtime 判断是否 Windows 11（材质依赖它） */
  materialsSupported?: boolean;
  /** 已经在独立窗口里打开、主窗口不应再渲染的工具路由 */
  detached?: string[];
  title: string;
  version: string;
  jadeVersion: string;
  webviewVersion: string;
  windowId: number;
  webviewId: number;
  theme: "light" | "dark";
  topmost: boolean;
  pid: number;
  titlebarHeight: number;
}
