import {
  AlignLeft,
  CalendarClock,
  CalendarDays,
  Coffee,
  Component,
  AppWindow,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Columns3,
  Folder,
  Film,
  FolderTree,
  GalleryHorizontal,
  Gamepad2,
  Gauge,
  Globe,
  Keyboard,
  LayoutGrid,
  Link2,
  Layers,
  List,
  ListTree,
  Maximize2,
  Menu,
  MessageSquare,
  Minimize2,
  Monitor,
  MoveVertical,
  Network,
  PanelBottom,
  PanelTop,
  PanelsTopLeft,
  Rows3,
  SquareDashed,
  RefreshCw,
  SlidersHorizontal,
  RectangleHorizontal,
  Table,
  TextCursorInput,
  Type,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";

import { hasJadeBridge, hostApi } from "../lib/bridge";
import type { WindowTreeNode } from "../lib/types";

/** 控件类型 → 图标；没收录的类名统一用窗口图标 */
const KIND_ICONS: Record<string, LucideIcon> = {
  window: AppWindow,
  dialog: SquareDashed,
  button: RectangleHorizontal,
  edit: TextCursorInput,
  richedit: AlignLeft,
  static: Type,
  combobox: ChevronsUpDown,
  comboboxex: ChevronsUpDown,
  listbox: List,
  listview: Table,
  treeview: ListTree,
  tab: PanelsTopLeft,
  header: Rows3,
  toolbar: Menu,
  rebar: PanelTop,
  controlbar: PanelTop,
  statusbar: PanelBottom,
  progress: Gauge,
  trackbar: SlidersHorizontal,
  spin: ChevronsUpDown,
  hotkey: Keyboard,
  scrollbar: MoveVertical,
  mdi: Columns3,
  shell: Folder,
  directui: Layers,
  chromium: Globe,
  gecko: Globe,
  tooltip: MessageSquare,
  menu: Menu,
  animate: Film,
  calendar: CalendarDays,
  datetime: CalendarClock,
  ipaddress: Network,
  pager: GalleryHorizontal,
  link: Link2,
  desktop: Monitor,
  wpf: Component,
  winforms: Component,
  uwp: LayoutGrid,
  qt: Component,
  java: Coffee,
  tk: Component,
  gtk: Component,
  sdl: Gamepad2,
};

interface WindowTreeProps {
  windows: WindowTreeNode[];
  icons: Record<string, string>;
  selectedHwnd: number | null;
  searchQuery: string;
  preferHex: boolean;
  loading: boolean;
  onSelect: (hwnd: number) => void;
  onRefresh: () => void;
}

/**
 * 窗口树右键菜单（JadeView 原生菜单），value 是操作 id。
 * iconCodepoint 用 Windows Segoe Fluent Icons 编码，JadeView 默认图标字体
 * 可直接渲染；只给语义贴切的项配图标，其余留空。
 */
const TREE_MENU_ITEMS: Array<{
  value: string;
  label: string;
  separator?: boolean;
  iconCodepoint?: number;
  danger?: boolean;
  submenu?: boolean;
  parent?: string;
}> = [
  { value: "highlight", label: "高亮闪烁", iconCodepoint: 0xE7E6 }, // Highlight
  { value: "refresh", label: "刷新窗口树", iconCodepoint: 0xE72C }, // Refresh
  { value: "sep1", label: "", separator: true },
  { value: "copy_hwnd", label: "复制 HWND", iconCodepoint: 0xE8C8 }, // Copy
  { value: "copy_class", label: "复制窗口类名", iconCodepoint: 0xE8C8 },
  { value: "copy_title", label: "复制窗口标题", iconCodepoint: 0xE8C8 },
  { value: "sep2", label: "", separator: true },
  // 窗口状态操作收进二级菜单，避免一级菜单过长
  { value: "window_ops", label: "窗口操作", submenu: true },
  { value: "front", label: "置前激活", iconCodepoint: 0xE74A, parent: "window_ops" }, // UpArrow
  { value: "minimize", label: "最小化", iconCodepoint: 0xE74B, parent: "window_ops" }, // DownArrow
  { value: "maximize", label: "最大化", iconCodepoint: 0xE740, parent: "window_ops" }, // FullScreen
  { value: "restore", label: "还原", iconCodepoint: 0xE73F, parent: "window_ops" }, // BackToWindow
  { value: "sep3", label: "", separator: true },
  { value: "close", label: "关闭窗口", iconCodepoint: 0xE711, danger: true }, // Cancel
];

function matchesQuery(node: WindowTreeNode, q: string): boolean {
  if (!q) return true;
  const low = q.toLowerCase();
  if (node.title.toLowerCase().includes(low)) return true;
  if (node.className.toLowerCase().includes(low)) return true;
  if (node.processName.toLowerCase().includes(low)) return true;
  if (String(node.hwnd).includes(low)) return true;
  if (node.hwndHex.toLowerCase().includes(low)) return true;
  return node.hwndHex.toLowerCase().replace(/^0x0*/, "").includes(low.replace(/^0x0*/, ""));
}

function filterTree(node: WindowTreeNode, q: string): WindowTreeNode | null {
  if (!q) return node;
  const children = node.children
    .map((child) => filterTree(child, q))
    .filter((child): child is WindowTreeNode => child !== null);
  if (matchesQuery(node, q) || children.length > 0) {
    return { ...node, children };
  }
  return null;
}

function findTrail(nodes: WindowTreeNode[], target: number, trail: number[] = []): number[] | null {
  for (const node of nodes) {
    if (node.hwnd === target) return trail;
    const found = findTrail(node.children, target, [...trail, node.hwnd]);
    if (found) return found;
  }
  return null;
}

function collectExpandable(node: WindowTreeNode, out: Set<number>) {
  if (node.children.length > 0) {
    out.add(node.hwnd);
    for (const child of node.children) collectExpandable(child, out);
  }
}

export function WindowTree({
  windows,
  icons,
  selectedHwnd,
  searchQuery,
  preferHex,
  loading,
  onSelect,
  onRefresh,
}: WindowTreeProps) {
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set());
  const selectedRef = useRef<HTMLDivElement | null>(null);
  const lastScroll = useRef<{ hwnd: number; tree: WindowTreeNode[]; term: string } | null>(null);
  const menuRequestId = useRef(0);

  const openContextMenu = (event: MouseEvent<HTMLDivElement>, node: WindowTreeNode) => {
    if (!hasJadeBridge()) return;
    event.preventDefault();
    event.stopPropagation();
    onSelect(node.hwnd);
    menuRequestId.current += 1;
    void hostApi.showSelectMenu({
      items: TREE_MENU_ITEMS,
      mode: "menu",
      requestId: String(menuRequestId.current),
      context: { source: "window-tree", hwnd: node.hwnd },
      x: event.clientX,
      y: event.clientY,
    });
  };

  const trimmed = searchQuery.trim();

  const visibleRoots = useMemo(() => {
    if (!trimmed) return windows;
    return windows
      .map((node) => filterTree(node, trimmed))
      .filter((node): node is WindowTreeNode => node !== null);
  }, [windows, trimmed]);

  // 定位选中节点：先把祖先链展开，等 React 提交、目标行挂载后再滚动。
  // 顶层窗口的祖先链是空数组，也必须滚过去（之前用 length > 0 判断给漏了）。
  useEffect(() => {
    if (!selectedHwnd) return;
    const trail = findTrail(windows, selectedHwnd);
    if (trail === null) return;
    if (trail.some((hwnd) => !expanded.has(hwnd))) {
      setExpanded((prev) => new Set([...prev, ...trail]));
      return;
    }
    const previous = lastScroll.current;
    if (previous && previous.hwnd === selectedHwnd && previous.tree === windows && previous.term === trimmed) {
      return;
    }
    let frame = 0;
    const tick = () => {
      if (selectedRef.current) {
        selectedRef.current.scrollIntoView({ block: "nearest" });
        lastScroll.current = { hwnd: selectedHwnd, tree: windows, term: trimmed };
        return;
      }
      // 目标行还没挂载（比如刚展开/过滤条件刚清空），下一帧再试
      if (frame++ < 10) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, [windows, selectedHwnd, expanded, trimmed]);

  const toggleNode = (hwnd: number) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(hwnd)) next.delete(hwnd);
      else next.add(hwnd);
      return next;
    });
  };

  const expandAll = () => {
    const all = new Set<number>();
    for (const node of windows) collectExpandable(node, all);
    setExpanded(all);
  };

  const renderNode = (node: WindowTreeNode, depth: number) => {
    const hasChildren = node.children.length > 0;
    const isExpanded = Boolean(trimmed) || expanded.has(node.hwnd);
    const isSelected = selectedHwnd === node.hwnd;
    const iconSrc = node.iconKey ? icons[node.iconKey] : undefined;
    const TypeIcon = KIND_ICONS[node.kind] ?? AppWindow;

    return (
      <div key={node.hwnd}>
        <div
          ref={isSelected ? selectedRef : undefined}
          className={`tree-row${isSelected ? " is-selected" : ""}${!node.visible || node.cloaked ? " is-hidden-win" : ""}`}
          style={{ paddingLeft: `${depth * 16 + 4}px` }}
          onClick={() => onSelect(node.hwnd)}
          onDoubleClick={() => {
            if (hasChildren) toggleNode(node.hwnd);
          }}
          onContextMenu={(event) => openContextMenu(event, node)}
        >
          <button
            type="button"
            className="tree-chevron"
            style={{ visibility: hasChildren ? "visible" : "hidden" }}
            onClick={(e) => {
              e.stopPropagation();
              toggleNode(node.hwnd);
            }}
            aria-label={isExpanded ? "折叠" : "展开"}
          >
            {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </button>

          {iconSrc ? (
            <img className="tree-icon" src={iconSrc} alt="" draggable={false} />
          ) : (
            <span className={`tree-icon-fallback kind-${node.kind}`}>
              <TypeIcon size={13} />
            </span>
          )}

          <span className="tree-hwnd">{preferHex ? node.hwndHex : node.hwnd}</span>
          <span className="tree-class">{node.className || "(无类名)"}</span>
          {node.isSelf ? <span className="tree-self-tag" title="属于本应用进程">自身</span> : null}
          {node.title ? <span className="tree-title">· {node.title}</span> : null}
          {depth === 0 && node.processName ? <span className="tree-proc">{node.processName}</span> : null}
        </div>
        {hasChildren && isExpanded ? node.children.map((child) => renderNode(child, depth + 1)) : null}
      </div>
    );
  };

  return (
    <>
      <div className="pane-header">
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <FolderTree size={13.5} />
          顶层窗口 (Z-Order)
        </span>
        <div className="pane-header__actions">
          <button type="button" className="icon-btn" onClick={expandAll} title="展开全部">
            <Maximize2 size={12.5} />
          </button>
          <button type="button" className="icon-btn" onClick={() => setExpanded(new Set())} title="全部折叠">
            <Minimize2 size={12.5} />
          </button>
          <button type="button" className="icon-btn" onClick={onRefresh} disabled={loading} title="刷新窗口树">
            <RefreshCw size={12.5} className={loading ? "spin" : ""} />
          </button>
        </div>
      </div>

      <div className="tree-scroll">
        {visibleRoots.length > 0 ? (
          visibleRoots.map((node) => renderNode(node, 0))
        ) : (
          <div className="empty-state">
            <span>{loading ? "正在枚举桌面窗口..." : "没有匹配的窗口"}</span>
          </div>
        )}
      </div>
    </>
  );
}
