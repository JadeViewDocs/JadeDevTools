import { useCallback, useEffect, useState, type MouseEvent } from "react";
import { HashRouter, Navigate, Route, Routes, useNavigate } from "react-router-dom";

import { guardDetached, useDetachedRoutes } from "./components/DetachedNotice";
import { Sidebar } from "./components/Sidebar";
import { openTitlebarContextMenu, TitleBar } from "./components/TitleBar";
import { hasJadeBridge, hostApi } from "./lib/bridge";
import { TOOL_ROUTES } from "./lib/routes";
import { TitlebarSlotProvider } from "./lib/toolbar";
import {
  applyDocumentTheme,
  originFromEvent,
  revealTheme,
  type ThemeSwitchOrigin,
} from "./lib/themeTransition";
import type { AppInfo } from "./lib/types";
import { CodecPage } from "./pages/CodecPage";
import { ColorPickerPage } from "./pages/ColorPickerPage";
import { IconGenPage } from "./pages/IconGenPage";
import { PlaceholderToolPage } from "./pages/PlaceholderToolPage";
import { QrCodePage } from "./pages/QrCodePage";
import { RegexPage } from "./pages/RegexPage";
import { SettingsPage } from "./pages/SettingsPage";
import { TimestampPage } from "./pages/TimestampPage";
import { WindowSpyPage } from "./pages/WindowSpyPage";

/** 宿主原生菜单里选了「打开」时，由它把当前窗口导航过去 */
function NavCommandBridge() {
  const navigate = useNavigate();
  useEffect(() => hostApi.onNavOpen((payload) => {
    if (payload?.route) navigate(payload.route);
  }), [navigate]);
  return null;
}

function resolveTheme(pref: "light" | "dark" | "system"): "light" | "dark" {
  if (pref === "light" || pref === "dark") return pref;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export default function App() {
  // 从侧边栏右键「以独立窗口打开」时宿主会带这个参数：该窗口只显示单个工具
  const standalone = new URLSearchParams(window.location.search).get("standalone") === "1";
  const [detachedRoutes, setDetachedRoutes] = useDetachedRoutes(standalone);
  // 独立窗口永远不守卫自己（双保险：hook 里也已经跳过订阅）
  const guardedRoutes = standalone ? [] : detachedRoutes;
  const [themePref, setThemePref] = useState<"light" | "dark" | "system">(() => {
    const saved = localStorage.getItem("jadedevtools.theme");
    return saved === "light" || saved === "dark" || saved === "system" ? saved : "system";
  });
  const [resolvedTheme, setResolvedTheme] = useState<"light" | "dark">(() => resolveTheme(themePref));
  const [material, setMaterial] = useState<string>(() => {
    // 独立窗口由宿主在 URL 里带过来，保证首帧就是对的材质；否则退回本地存储
    const fromUrl = new URLSearchParams(window.location.search).get("material");
    return fromUrl ?? localStorage.getItem("jadedevtools.material") ?? "default";
  });
  const [topmost, setTopmost] = useState(false);
  const [sidebarExpanded, setSidebarExpanded] = useState(false);
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);

  const applyTheme = useCallback((pref: "light" | "dark" | "system", origin?: ThemeSwitchOrigin) => {
    // 圆形揭示必须在 startViewTransition 的回调里同步落 DOM；异步部分只负责偏好与宿主
    revealTheme(pref, () => {
      setThemePref(pref);
      localStorage.setItem("jadedevtools.theme", pref);
      setResolvedTheme(resolveTheme(pref));
      if (!hasJadeBridge()) return;
      void hostApi.setTheme(pref).then((res) => {
        setResolvedTheme(res.theme);
        applyDocumentTheme(res.theme);
      }).catch(() => {
        // 脱离宿主预览时忽略
      });
    }, { origin });
  }, []);

  useEffect(() => {
    applyDocumentTheme(resolvedTheme);
  }, [resolvedTheme]);

  // 背景材质只影响原生窗口；页面靠 data-material 切成半透明，露出 DWM 的云母/亚克力
  useEffect(() => {
    document.documentElement.dataset.material = material;
    localStorage.setItem("jadedevtools.material", material);
  }, [material]);

  const applyMaterial = useCallback(async (next: string) => {
    if (!hasJadeBridge()) {
      setMaterial(next);
      return;
    }
    try {
      const res = await hostApi.setMaterial(next);
      setMaterial(res.material);
    } catch (err) {
      // 失败就保持原样，别把页面切成透明的（否则会直接看到桌面）
      console.error("[material] 切换失败", err);
    }
  }, []);

  // 材质也是全局设置，宿主管着所有窗口的原生 backdrop
  useEffect(() => hostApi.onMaterialChanged((payload) => {
    if (payload?.material) setMaterial(payload.material);
  }), []);

  // 外观是全局设置：任何一个窗口切换，其它窗口跟着走（含开关高亮）
  useEffect(() => hostApi.onThemeChanged((payload) => {
    if (!payload?.pref || !payload?.theme) return;
    setThemePref(payload.pref);
    setResolvedTheme(payload.theme);
    // 别的窗口切的主题：直接落 DOM，不在这里播扩散，避免两个窗口同时闪
    applyDocumentTheme(payload.theme);
    localStorage.setItem("jadedevtools.theme", payload.pref);
  }), []);

  useEffect(() => {
    if (!hasJadeBridge()) return;
    hostApi.getAppInfo().then((info) => {
      setAppInfo(info);
      setTopmost(info.topmost);
      // 独立窗口本身就是那个「已独立」的页面，不能拿这份列表守卫自己
      if (!standalone) setDetachedRoutes(Array.isArray(info.detached) ? info.detached : []);
      if (themePref === "system") {
        setResolvedTheme(info.theme);
        applyDocumentTheme(info.theme);
      } else {
        void hostApi.setTheme(themePref);
      }
    }).catch(() => {});
  }, [themePref, applyMaterial]);

  const handleToggleTheme = (event: MouseEvent<HTMLButtonElement>) => {
    const next = resolvedTheme === "dark" ? "light" : "dark";
    void applyTheme(next, originFromEvent(event));
  };

  const handleToggleTopmost = async () => {
    const next = !topmost;
    setTopmost(next);
    if (hasJadeBridge()) {
      try {
        const res = await hostApi.setTopmost(next);
        setTopmost(res.topmost);
      } catch {
        setTopmost(!next);
      }
    }
  };

  const handleOpenDevtools = () => {
    if (hasJadeBridge()) {
      void hostApi.openDevtools();
    }
  };

  return (
    <HashRouter>
      <TitlebarSlotProvider>
        <NavCommandBridge />
        <div className={`app-shell${standalone ? " app-shell--standalone" : ""}`}>
          {standalone ? null : (
            <Sidebar
              expanded={sidebarExpanded}
              detached={guardedRoutes}
              onHeaderContextMenu={(event) =>
                openTitlebarContextMenu(event, {
                  requestId: `tb-rail-${Date.now()}`,
                  topmost,
                  themePref,
                  sidebarExpanded,
                  standalone,
                })
              }
            />
          )}
          <div className="app-main">
            <TitleBar
              theme={resolvedTheme}
              themePref={themePref}
              topmost={topmost}
              sidebarExpanded={sidebarExpanded}
              onToggleSidebar={() => setSidebarExpanded((v) => !v)}
              standalone={standalone}
              onToggleTheme={handleToggleTheme}
              onSelectTheme={(pref) => void applyTheme(pref)}
              onToggleTopmost={() => void handleToggleTopmost()}
              onOpenDevtools={handleOpenDevtools}
            />
            <main className="app-body">
              <Routes>
                <Route path="/" element={<Navigate to="/window-spy" replace />} />
                <Route
                  path="/window-spy"
                  element={guardDetached(guardedRoutes, "/window-spy", "窗口探测", <WindowSpyPage />)}
                />
                <Route
                  path="/color-picker"
                  element={guardDetached(guardedRoutes, "/color-picker", "屏幕取色", <ColorPickerPage />)}
                />
                <Route
                  path="/icon-gen"
                  element={guardDetached(guardedRoutes, "/icon-gen", "图标生成", <IconGenPage />)}
                />
                <Route
                  path="/codec"
                  element={guardDetached(guardedRoutes, "/codec", "编码转换", <CodecPage />)}
                />
                <Route
                  path="/regex"
                  element={guardDetached(guardedRoutes, "/regex", "正则调试", <RegexPage />)}
                />
                <Route
                  path="/qr"
                  element={guardDetached(guardedRoutes, "/qr", "二维码", <QrCodePage />)}
                />
                <Route
                  path="/timestamp"
                  element={guardDetached(guardedRoutes, "/timestamp", "时间戳", <TimestampPage />)}
                />
                {TOOL_ROUTES.filter((r) => !r.ready).map((route) => (
                  <Route
                    key={route.id}
                    path={route.path}
                    element={guardDetached(guardedRoutes, route.path, route.label, <PlaceholderToolPage route={route} />)}
                  />
                ))}
                <Route
                  path="/settings"
                  element={guardDetached(
                    detachedRoutes,
                    "/settings",
                    "偏好设置",
                    <SettingsPage
                      themePref={themePref}
                      appInfo={appInfo}
                      topmost={topmost}
                      onChangeTheme={(pref, event) => void applyTheme(pref, event ? originFromEvent(event) : undefined)}
                      onToggleTopmost={() => void handleToggleTopmost()}
                      onOpenDevtools={handleOpenDevtools}
                      material={material}
                      materialsSupported={appInfo?.materialsSupported !== false}
                      onChangeMaterial={(next) => void applyMaterial(next)}
                    />,
                  )}
                />
                <Route path="*" element={<Navigate to="/window-spy" replace />} />
              </Routes>
            </main>
          </div>
        </div>
      </TitlebarSlotProvider>
    </HashRouter>
  );
}
