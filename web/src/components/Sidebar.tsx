import { Crosshair, Settings } from "lucide-react";
import { animate, motion, useMotionValue, useReducedMotionConfig, useTransform, type Transition } from "motion/react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { NavLink, useLocation } from "react-router-dom";

import { hostApi } from "../lib/bridge";
import { ROUTE_ICONS, TOOL_ROUTES } from "../lib/routes";

const INDICATOR_HEIGHT = 16;
const MAX_INDICATOR_HEIGHT = 38;
const LEAD_SPRING: Transition = { type: "spring", stiffness: 620, damping: 42, mass: 0.72 };
const TRAIL_SPRING: Transition = { type: "spring", stiffness: 440, damping: 36, mass: 0.86, delay: 0.018 };
const LEFT_SPRING: Transition = { type: "spring", stiffness: 480, damping: 36 };

interface SidebarProps {
  expanded: boolean;
  /** 已经被独立窗口接管的工具路由 */
  detached: string[];
  onHeaderContextMenu?: (event: MouseEvent<HTMLDivElement>) => void;
}

export function Sidebar({ expanded, detached, onHeaderContextMenu }: SidebarProps) {
  const location = useLocation();
  const railRef = useRef<HTMLElement>(null);
  const reducedMotion = useReducedMotionConfig();
  const toolRoutes = TOOL_ROUTES.filter((r) => r.id !== "settings");
  const settingsRoute = TOOL_ROUTES.find((r) => r.id === "settings");

  // Windows 11 NavigationView 竖条：前缘先到、尾端延迟追赶，移动时适度拉长
  const indicatorTop = useMotionValue(0);
  const indicatorBottom = useMotionValue(INDICATOR_HEIGHT);
  const indicatorLeft = useMotionValue(0);
  const movingDownRef = useRef(true);
  const indicatorY = useTransform(
    [indicatorTop, indicatorBottom],
    ([top, bottom]: number[]) =>
      movingDownRef.current ? Math.max(top, bottom - MAX_INDICATOR_HEIGHT) : top,
  );
  const indicatorHeight = useTransform(
    [indicatorTop, indicatorBottom],
    ([top, bottom]: number[]) => Math.min(MAX_INDICATOR_HEIGHT, Math.max(INDICATOR_HEIGHT, bottom - top)),
  );
  const [indicatorVisible, setIndicatorVisible] = useState(false);
  const indicatorAnimations = useRef<Array<{ stop: () => void }>>([]);
  const indicatorTarget = useRef<{ top: number; left: number } | null>(null);

  const stopIndicatorAnimations = useCallback(() => {
    for (const animation of indicatorAnimations.current) animation.stop();
    indicatorAnimations.current = [];
  }, []);

  useEffect(() => () => stopIndicatorAnimations(), [stopIndicatorAnimations]);

  // 相对整个 aside 量位置：工具项在 nav 里，设置项在 footer 里，竖条要跨两者移动
  const measureSelected = useCallback(() => {
    const rail = railRef.current;
    if (!rail) return null;
    const target = rail.querySelector<HTMLElement>('[data-nav-active="true"]');
    if (!target) return null;
    const railRect = rail.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const top = targetRect.top - railRect.top + (targetRect.height - INDICATOR_HEIGHT) / 2;
    return { top, bottom: top + INDICATOR_HEIGHT, left: targetRect.left - railRect.left };
  }, []);

  const activeTargetKey = `${location.pathname}|${expanded}|${detached.join(",")}`;

  useLayoutEffect(() => {
    const rect = measureSelected();
    if (!rect) {
      setIndicatorVisible(false);
      indicatorTarget.current = null;
      return;
    }
    setIndicatorVisible(true);
    const previous = indicatorTarget.current;
    indicatorTarget.current = { top: rect.top, left: rect.left };

    if (!previous || reducedMotion) {
      stopIndicatorAnimations();
      indicatorTop.set(rect.top);
      indicatorBottom.set(rect.bottom);
      indicatorLeft.set(rect.left);
      return;
    }

    const delta = rect.top - previous.top;
    if (Math.abs(delta) < 1 && Math.abs(rect.left - previous.left) < 1) return;

    stopIndicatorAnimations();
    const movingDown = delta >= 0;
    movingDownRef.current = movingDown;
    indicatorAnimations.current = [
      animate(indicatorTop, rect.top, movingDown ? TRAIL_SPRING : LEAD_SPRING),
      animate(indicatorBottom, rect.bottom, movingDown ? LEAD_SPRING : TRAIL_SPRING),
      animate(indicatorLeft, rect.left, LEFT_SPRING),
    ];
  }, [activeTargetKey, indicatorBottom, indicatorLeft, indicatorTop, measureSelected, reducedMotion, stopIndicatorAnimations]);

  useEffect(() => {
    const rail = railRef.current;
    if (!rail || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const rect = measureSelected();
      if (!rect) return;
      const target = indicatorTarget.current;
      if (target && Math.abs(rect.top - target.top) < 1 && Math.abs(rect.left - target.left) < 1) return;
      indicatorTarget.current = { top: rect.top, left: rect.left };
      stopIndicatorAnimations();
      indicatorTop.set(rect.top);
      indicatorBottom.set(rect.bottom);
      indicatorLeft.set(rect.left);
    });
    observer.observe(rail);
    return () => observer.disconnect();
  }, [indicatorBottom, indicatorLeft, indicatorTop, measureSelected, stopIndicatorAnimations]);

  /** 该工具已在独立窗口里跑：点击导航改成激活那个窗口，而不是在主窗口再开一份 */
  const focusIfDetached = (route: { path: string }) => (event: React.MouseEvent) => {
    if (!detached.includes(route.path)) return;
    event.preventDefault();
    void hostApi.focusTool(route.path).catch((err) => console.error("[nav] 激活独立窗口失败", err));
  };

  /** 右键交给宿主弹 JadeView 原生菜单（打开 / 独立窗口 / 复制路由） */
  const handleContextMenu = (route: { path: string; label: string }) => (event: React.MouseEvent) => {
    event.preventDefault();
    void hostApi.showNavMenu({ route: route.path, label: route.label }).catch((err) => {
      // 不要在开发期吞掉错误：bridge 不通 / 宿主没实现时用户只会觉得「右键没反应」
      console.error("[nav] 右键菜单调用失败", err);
    });
  };

  return (
    <aside
      ref={railRef}
      className={`mac-rail${expanded ? " is-expanded" : ""}`}
      aria-label="工具导航"
    >
      {indicatorVisible ? (
        <motion.span
          className="mac-rail__indicator"
          aria-hidden="true"
          style={{ x: indicatorLeft, y: indicatorY, height: indicatorHeight }}
        />
      ) : null}
      <div className="mac-rail__header" jade-region-drag="" onContextMenu={onHeaderContextMenu}>
        <div className="mac-rail__logo" title="JadeDevTools" aria-hidden="true">
          <Crosshair size={14} strokeWidth={2.3} />
        </div>
        {expanded ? <span className="mac-rail__brand">JadeDevTools</span> : null}
      </div>

      <nav className="mac-rail__nav">
        {toolRoutes.map((route) => {
          const Icon = ROUTE_ICONS[route.id] ?? Crosshair;
          const isActive = location.pathname === route.path;
          return (
            <NavLink
              key={route.id}
              to={route.path}
              className={`mac-rail__item${isActive ? " is-active" : ""}${!route.ready ? " is-muted" : ""}`}
              data-nav-active={isActive}
              title={
                detached.includes(route.path)
                  ? `${route.label} · 已在独立窗口中打开，点击切换过去`
                  : expanded
                    ? route.subtitle
                    : `${route.label} · ${route.subtitle}`
              }
              onContextMenu={handleContextMenu(route)}
              onClick={focusIfDetached(route)}
            >
              <span className="mac-rail__icon-wrap">
                <Icon size={17} strokeWidth={1.85} className="mac-rail__icon" />
                {detached.includes(route.path) ? <span className="mac-rail__dot" aria-hidden="true" /> : null}
              </span>
              {expanded ? <span className="mac-rail__label">{route.label}</span> : null}
            </NavLink>
          );
        })}
      </nav>

      {settingsRoute ? (
        <div className="mac-rail__footer">
          <NavLink
            to={settingsRoute.path}
            className={`mac-rail__item${location.pathname === settingsRoute.path ? " is-active" : ""}`}
            data-nav-active={location.pathname === settingsRoute.path}
            title={expanded ? settingsRoute.subtitle : settingsRoute.label}
            onContextMenu={handleContextMenu(settingsRoute)}
            onClick={focusIfDetached(settingsRoute)}
          >
            <span className="mac-rail__icon-wrap">
              <Settings size={17} strokeWidth={1.85} className="mac-rail__icon" />
              {detached.includes(settingsRoute.path) ? <span className="mac-rail__dot" aria-hidden="true" /> : null}
            </span>
            {expanded ? <span className="mac-rail__label">{settingsRoute.label}</span> : null}
          </NavLink>
        </div>
      ) : null}
    </aside>
  );
}
