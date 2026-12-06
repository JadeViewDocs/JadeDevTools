import { Crosshair, Moon, PanelLeft, Pin, PinOff, Sun, Terminal } from "lucide-react";
import { useCallback, useEffect, useRef, type MouseEvent } from "react";
import { useLocation } from "react-router-dom";

import { hasJadeBridge, hostApi } from "../lib/bridge";
import { ROUTE_ICONS, TOOL_ROUTES } from "../lib/routes";
import { useTitlebarContent } from "../lib/toolbar";

interface TitleBarProps {
  theme: "light" | "dark";
  themePref: "light" | "dark" | "system";
  topmost: boolean;
  sidebarExpanded: boolean;
  onToggleSidebar: () => void;
  /** 独立工具窗口：没有侧边栏，也就不需要折叠按钮 */
  standalone?: boolean;
  onToggleTheme: (event: MouseEvent<HTMLButtonElement>) => void;
  onSelectTheme: (pref: "light" | "dark" | "system") => void;
  onToggleTopmost: () => void;
  onOpenDevtools: () => void;
}

export function openTitlebarContextMenu(
  event: MouseEvent<HTMLElement>,
  opts: {
    requestId: string;
    topmost: boolean;
    themePref: "light" | "dark" | "system";
    sidebarExpanded: boolean;
    standalone: boolean;
  },
) {
  if (!hasJadeBridge()) return;
  const target = event.target as HTMLElement | null;
  if (target?.closest("[jade-region-no-drag]")) return;
  event.preventDefault();
  event.stopPropagation();

  const x = event.clientX;
  const y = event.clientY;

  void (async () => {
    let maximized = false;
    try {
      const state = await hostApi.getWindowState();
      maximized = state.maximized;
    } catch {
      // ignore
    }

    const items: Parameters<typeof hostApi.showSelectMenu>[0]["items"] = [
      { value: "restore", label: "还原(R)", disabled: !maximized, iconCodepoint: 0xe73f },
      { value: "minimize", label: "最小化(N)", iconCodepoint: 0xe738 },
      { value: "maximize", label: "最大化(X)", disabled: maximized, iconCodepoint: 0xe740 },
      { value: "_sep1", label: "", separator: true },
      {
        value: "topmost",
        label: opts.topmost ? "取消置顶" : "窗口置顶",
        iconCodepoint: opts.topmost ? 0xe77a : 0xe718,
      },
      {
        value: "theme-menu",
        label: "外观主题",
        submenu: true,
        iconCodepoint: 0xe790,
      },
      {
        value: "theme-light",
        label: "浅色外观",
        parent: "theme-menu",
        checked: opts.themePref === "light",
      },
      {
        value: "theme-dark",
        label: "深色外观",
        parent: "theme-menu",
        checked: opts.themePref === "dark",
      },
      {
        value: "theme-system",
        label: "跟随系统",
        parent: "theme-menu",
        checked: opts.themePref === "system",
      },
      ...(opts.standalone
        ? []
        : [
            {
              value: "toggle-sidebar",
              label: opts.sidebarExpanded ? "收起侧边栏" : "展开侧边栏",
              iconCodepoint: 0xe8a0,
            },
          ]),
      { value: "devtools", label: "开发者工具", iconCodepoint: 0xec7a },
      { value: "_sep2", label: "", separator: true },
      { value: "close", label: "关闭(C)", accelerator: "Alt+F4", iconCodepoint: 0xe711, danger: true },
    ];

    void hostApi.showSelectMenu({
      items,
      mode: "menu",
      requestId: opts.requestId,
      context: { source: "titlebar" },
      x,
      y,
    });
  })();
}

export function TitleBar({
  theme,
  themePref,
  topmost,
  sidebarExpanded,
  onToggleSidebar,
  onToggleTheme,
  onSelectTheme,
  onToggleTopmost,
  onOpenDevtools,
  standalone = false,
}: TitleBarProps) {
  const location = useLocation();
  const toolbarContent = useTitlebarContent();
  const activeRoute = TOOL_ROUTES.find((r) => location.pathname.startsWith(r.path)) ?? TOOL_ROUTES[0];
  const ActiveIcon = ROUTE_ICONS[activeRoute.id] ?? Crosshair;
  const menuReqId = useRef(0);

  const handleContextMenu = useCallback(
    (event: MouseEvent<HTMLElement>) => {
      menuReqId.current += 1;
      openTitlebarContextMenu(event, {
        requestId: `tb-${menuReqId.current}`,
        topmost,
        themePref,
        sidebarExpanded,
        standalone,
      });
    },
    [topmost, themePref, sidebarExpanded, standalone],
  );

  useEffect(() => {
    return hostApi.onSelectMenuResult((data) => {
      if (data.source !== "titlebar") return;
      switch (data.value) {
        case "restore":
        case "minimize":
        case "maximize":
        case "close":
          void hostApi.windowAction(data.value);
          break;
        case "topmost":
          onToggleTopmost();
          break;
        case "theme-light":
          onSelectTheme("light");
          break;
        case "theme-dark":
          onSelectTheme("dark");
          break;
        case "theme-system":
          onSelectTheme("system");
          break;
        case "toggle-sidebar":
          onToggleSidebar();
          break;
        case "devtools":
          onOpenDevtools();
          break;
      }
    });
  }, [onOpenDevtools, onSelectTheme, onToggleSidebar, onToggleTopmost]);

  return (
    <header className="titlebar" jade-region-drag="" onContextMenu={handleContextMenu}>
      <div className="titlebar__left">
        {standalone ? null : (
          <button
            type="button"
            className={`mac-tb-btn${sidebarExpanded ? " is-subtle-active" : ""}`}
            onClick={onToggleSidebar}
            title={sidebarExpanded ? "切换为图标栏" : "展开工具名称"}
            jade-region-no-drag=""
          >
            <PanelLeft size={15} strokeWidth={1.75} />
          </button>
        )}
        <div className="titlebar__title-group">
          {standalone ? (
            <ActiveIcon size={15} strokeWidth={1.9} className="titlebar__route-icon" />
          ) : null}
          <span className="titlebar__title">{activeRoute.label}</span>
        </div>
      </div>

      {toolbarContent ? (
        <div className="titlebar__slot">
          {toolbarContent}
        </div>
      ) : null}

      <div className="titlebar__drag-spacer" aria-hidden="true" />

      <div className="titlebar__right" jade-region-no-drag="">
        <button
          type="button"
          className={`mac-tb-btn${topmost ? " is-active" : ""}`}
          onClick={onToggleTopmost}
          title={topmost ? "取消窗口置顶" : "窗口置顶"}
        >
          {topmost ? <Pin size={14} strokeWidth={1.8} /> : <PinOff size={14} strokeWidth={1.8} />}
        </button>
        <button
          type="button"
          className="mac-tb-btn"
          onClick={onToggleTheme}
          title={theme === "dark" ? "切换到浅色外观" : "切换到深色外观"}
        >
          {theme === "dark" ? <Sun size={14} strokeWidth={1.8} /> : <Moon size={14} strokeWidth={1.8} />}
        </button>
        <button
          type="button"
          className="mac-tb-btn"
          onClick={onOpenDevtools}
          title="打开前端开发者工具"
        >
          <Terminal size={14} strokeWidth={1.8} />
        </button>
      </div>

      {/* Reserved 138px x 48px zone for JadeView BarOverlay native caption buttons */}
      <div className="titlebar__caption-reserve" aria-hidden="true" />
    </header>
  );
}
