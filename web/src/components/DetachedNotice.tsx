import { ExternalLink, X } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";

import { hostApi } from "../lib/bridge";

/** 主窗口里替代被独立窗口接管的工具页 */
export function DetachedNotice({ route, label }: { route: string; label: string }) {
  return (
    <div className="page-scroll">
      <div className="page-container">
        <div className="prop-card detached-card">
          <span className="detached-card__icon">
            <ExternalLink size={22} />
          </span>
          <h2>{label} 已在独立窗口中打开</h2>
          <p>同一个工具同时渲染在两个窗口，状态会各自跑偏，所以主窗口这边先停掉了。</p>
          <div className="detached-card__actions">
            <button type="button" className="btn btn--primary" onClick={() => void hostApi.focusTool(route)}>
              切到独立窗口
            </button>
            <button type="button" className="btn" onClick={() => void hostApi.closeTool(route)}>
              <X size={13} />
              关闭独立窗口
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * 路由守卫：该路由已经被独立窗口占用时，用提示页替换掉真实页面。
 * standalone 窗口自身永远不守卫（它就是那个独立窗口）。
 */
export function useDetachedRoutes(
  standalone: boolean,
): [string[], (routes: string[]) => void] {
  const [routes, setRoutes] = useState<string[]>([]);
  const handler = useCallback((payload: { routes?: string[] }) => {
    setRoutes(Array.isArray(payload?.routes) ? payload.routes : []);
  }, []);

  useEffect(() => {
    if (standalone) {
      setRoutes([]);
      return undefined;
    }
    return hostApi.onStandaloneState(handler);
  }, [handler, standalone]);

  return [routes, setRoutes];
}

export function guardDetached(
  detached: string[],
  path: string,
  label: string,
  node: ReactNode,
): ReactNode {
  return detached.includes(path) ? <DetachedNotice route={path} label={label} /> : node;
}
