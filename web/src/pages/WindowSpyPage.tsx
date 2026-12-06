import { Crosshair, MousePointerClick, Search, SlidersHorizontal, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { InspectorPanel } from "../components/InspectorPanel";
import { WindowTree } from "../components/WindowTree";
import { hasJadeBridge, hostApi } from "../lib/bridge";
import { copyToClipboard } from "../lib/clipboard";
import { spyPanelPrefs } from "../lib/stores";
import { useSetTitlebarContent } from "../lib/toolbar";
import { usePersist } from "../lib/usePersist";
import type { SpyHoverPayload, WindowDetail, WindowTreeNode, WindowTreeResponse } from "../lib/types";

type PickMode = "drag" | "click";

const CANCEL_TEXT: Record<string, string> = {
  escape: "已取消探测 (Esc)",
  right_click: "已取消探测 (右键)",
  no_target: "松开时指针下没有可探测的窗口",
  stopped: "探测已停止",
};

function containsHwnd(nodes: WindowTreeNode[], target: number): boolean {
  for (const node of nodes) {
    if (node.hwnd === target || containsHwnd(node.children, target)) return true;
  }
  return false;
}

export function WindowSpyPage() {
  const [treeData, setTreeData] = useState<WindowTreeResponse | null>(null);
  const [selectedHwnd, setSelectedHwnd] = useState<number | null>(null);
  const [detail, setDetail] = useState<WindowDetail | null>(null);
  const [loadingTree, setLoadingTree] = useState(false);

  const [searchQuery, setSearchQuery] = useState("");
  // 探测/视图选项走持久化：关掉再开、重启宿主都保持上次的选择
  const [prefs, setPrefs] = usePersist(spyPanelPrefs);
  const { hideSelf, ignoreSelf, includeHidden, preferHex, swappedLayout } = prefs;

  const [pickMode, setPickMode] = useState<PickMode | null>(null);
  const [hoverInfo, setHoverInfo] = useState<SpyHoverPayload | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [treeWidth, setTreeWidth] = useState(() => {
    // 存下来的宽度可能比当前窗口还宽，先夹到合法区间
    const max = Math.max(240, window.innerWidth - 360);
    return Math.min(Math.max(prefs.treeWidth, 240), max);
  });

  const draggingSplit = useRef(false);
  const optionsReqId = useRef(0);
  const pickBusy = useRef(false);
  const toastTimer = useRef<number | null>(null);
  const treeRef = useRef<WindowTreeResponse | null>(null);

  const setTitlebarContent = useSetTitlebarContent();

  // 拖动结束后再落盘，避免拖动时每帧写 localStorage
  useEffect(() => {
    if (treeWidth === prefs.treeWidth) return;
    const timer = window.setTimeout(() => setPrefs({ treeWidth }), 250);
    return () => window.clearTimeout(timer);
  }, [prefs.treeWidth, setPrefs, treeWidth]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  useEffect(
    () => () => {
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    },
    [],
  );

  const loadTree = useCallback(async () => {
    if (!hasJadeBridge()) return;
    setLoadingTree(true);
    try {
      const data = await hostApi.getWindowTree(includeHidden);
      treeRef.current = data;
      setTreeData(data);
    } catch (error) {
      showToast(`枚举窗口失败: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setLoadingTree(false);
    }
  }, [includeHidden, showToast]);

  const inspectTarget = useCallback(
    async (hwnd: number | string) => {
      const numeric =
        typeof hwnd === "number" ? hwnd : Number.parseInt(hwnd, hwnd.toLowerCase().startsWith("0x") ? 16 : 10);
      if (!Number.isNaN(numeric)) setSelectedHwnd(numeric);
      if (!hasJadeBridge()) {
        showToast("未检测到 window.jade.invoke");
        return;
      }
      try {
        const info = await hostApi.inspectWindow(hwnd);
        setSelectedHwnd(info.hwnd);
        setDetail(info);
      } catch (error) {
        showToast(`探测失败: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
    [showToast],
  );

  const findNode = useCallback((hwnd: number, nodes?: WindowTreeNode[]): WindowTreeNode | null => {
    const list = nodes ?? treeRef.current?.windows ?? [];
    for (const node of list) {
      if (node.hwnd === hwnd) return node;
      const found = findNode(hwnd, node.children);
      if (found) return found;
    }
    return null;
  }, []);

  // 窗口树右键菜单的结果
  useEffect(() => {
    if (!hasJadeBridge()) return;
    return hostApi.onSelectMenuResult((data) => {
      if (data.source !== "window-tree") return;
      const hwnd = Number(data.hwnd);
      if (!hwnd || typeof data.value !== "string") return;
      void (async () => {
        const node = findNode(hwnd);
        switch (data.value) {
          case "refresh":
            await loadTree();
            return;
          case "copy_hwnd":
            if (node && await copyToClipboard(String(node.hwnd))) showToast("已复制 HWND");
            return;
          case "copy_class":
            if (node && await copyToClipboard(node.className)) showToast("已复制窗口类名");
            return;
          case "copy_title":
            if (node && node.title && await copyToClipboard(node.title)) showToast("已复制窗口标题");
            return;
          default:
            break;
        }
        try {
          if (data.value === "highlight") {
            const res = await hostApi.performWindowAction(hwnd, "highlight");
            const state = res && typeof res === "object"
              ? (res as { foreground?: boolean; broughtToFront?: boolean })
              : null;
            if (state?.broughtToFront) showToast("窗口原本不在前台，已置前并高亮闪烁");
            else if (state?.foreground) showToast("窗口已在前台，正在高亮闪烁");
            else showToast("已闪烁高亮窗口边框");
            return;
          }
          const action = data.value === "front" ? "bring_to_front" : data.value;
          await hostApi.performWindowAction(hwnd, action);
          showToast(`已执行：${data.value}`);
          if (action !== "close") {
            setTimeout(() => {
              if (selectedHwnd === hwnd) void inspectTarget(hwnd);
            }, 80);
          } else {
            setTimeout(() => void loadTree(), 200);
          }
        } catch (error) {
          showToast(error instanceof Error ? error.message : String(error));
        }
      })();
    });
  }, [findNode, loadTree, showToast, selectedHwnd, inspectTarget]);

  useEffect(() => {
    void loadTree();
  }, [loadTree]);

  // 宿主事件：hover / picked / cancelled / picker-state
  useEffect(() => {
    const offHover = hostApi.onSpyHover((payload) => setHoverInfo(payload));
    const offPicked = hostApi.onSpyPicked((payload) => {
      pickBusy.current = false;
      setPickMode(null);
      setHoverInfo(null);
      setSelectedHwnd(payload.hwnd);
      setDetail(payload.detail);
      // 锁定后清空过滤，保证窗口树能把这一行露出来并滚动过去
      setSearchQuery("");
      const snapshot = treeRef.current;
      if (!snapshot || !containsHwnd(snapshot.windows, payload.hwnd)) {
        // 抓到的是快照里没有的窗口（新开的、或之前被过滤掉）→ 重新枚举一次
        void loadTree();
      }
    });
    const offCancelled = hostApi.onSpyCancelled((payload) => {
      pickBusy.current = false;
      setPickMode(null);
      setHoverInfo(null);
      if (payload?.reason && payload.reason !== "picked") {
        showToast(CANCEL_TEXT[payload.reason] ?? `探测结束: ${payload.reason}`);
      }
    });
    const offState = hostApi.onPickerState((payload) => {
      if (payload && !payload.active) {
        pickBusy.current = false;
        setPickMode(null);
        setHoverInfo(null);
      }
    });
    return () => {
      offHover();
      offPicked();
      offCancelled();
      offState();
    };
  }, [loadTree, showToast]);

  // 卸载时收掉拾取会话，否则全屏捕获窗会一直盖着桌面
  useEffect(
    () => () => {
      if (pickBusy.current && hasJadeBridge()) void hostApi.stopPicker();
    },
    [],
  );

  // 探测期间隐藏系统指针：主窗口握住鼠标捕获时，光标由这里决定
  useEffect(() => {
    const root = document.documentElement;
    if (pickMode) {
      root.dataset.picking = "1";
      return () => {
        delete root.dataset.picking;
      };
    }
    return undefined;
  }, [pickMode]);

  // Esc 兜底（宿主侧也会检测）
  useEffect(() => {
    if (!pickMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && hasJadeBridge()) void hostApi.stopPicker().catch(() => {});
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pickMode]);

  // 重新获得焦点时跟宿主对一次状态
  useEffect(() => {
    const sync = () => {
      if (!hasJadeBridge()) return;
      void hostApi
        .getPickerState()
        .then((state) => {
          if (!state.active) {
            pickBusy.current = false;
            setPickMode(null);
          }
        })
        .catch(() => {});
    };
    window.addEventListener("focus", sync);
    return () => window.removeEventListener("focus", sync);
  }, []);

  // 兜底轮询：取消事件在窗口恢复时可能丢失，不能让页面永远停在「点选中」
  useEffect(() => {
    if (!pickMode || !hasJadeBridge()) return;
    const timer = window.setInterval(() => {
      void hostApi
        .getPickerState()
        .then((state) => {
          if (!state.active) {
            pickBusy.current = false;
            setPickMode(null);
            setHoverInfo(null);
          }
        })
        .catch(() => {});
    }, 1000);
    return () => window.clearInterval(timer);
  }, [pickMode]);

  // 探测与视图选项原生菜单结果
  useEffect(() => {
    if (!hasJadeBridge()) return;
    return hostApi.onSelectMenuResult((data) => {
      if (data.source !== "spy-options" || typeof data.value !== "string") return;
      switch (data.value) {
        case "hideSelf":
          setPrefs({ hideSelf: !hideSelf });
          break;
        case "ignoreSelf":
          setPrefs({ ignoreSelf: !ignoreSelf });
          break;
        case "includeHidden":
          setPrefs({ includeHidden: !includeHidden });
          break;
        case "preferHex":
          setPrefs({ preferHex: !preferHex });
          break;
        case "swappedLayout":
          setPrefs({ swappedLayout: !swappedLayout });
          break;
      }
    });
  }, [hideSelf, ignoreSelf, includeHidden, preferHex, setPrefs, swappedLayout]);

  // 左右分栏拖拽
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!draggingSplit.current) return;
      const total = window.innerWidth;
      const next = swappedLayout ? total - e.clientX : e.clientX - 56;
      setTreeWidth(Math.max(240, Math.min(total - 360, next)));
    };
    const onUp = () => {
      draggingSplit.current = false;
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [swappedLayout]);

  const beginPick = useCallback(
    async (mode: PickMode) => {
      if (!hasJadeBridge()) {
        showToast("请在 JadeView 桌面窗口中运行探测功能");
        return;
      }
      if (pickBusy.current) return;
      pickBusy.current = true;
      setPickMode(mode);
      setHoverInfo(null);
      try {
        await hostApi.startPicker({ mode, hideSelf, includeHidden: false, ignoreSelf });
      } catch (error) {
        pickBusy.current = false;
        setPickMode(null);
        showToast(`启动探测失败: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
    [hideSelf, ignoreSelf, showToast],
  );

  const handleJumpByQuery = useCallback(() => {
    const raw = searchQuery.trim();
    if (!raw) return;
    if (/^(0x[0-9a-f]+|\d+)$/i.test(raw)) {
      void inspectTarget(raw);
    } else {
      showToast("已按关键词过滤窗口树；输入十进制或 0x 句柄回车可直接定位");
    }
  }, [inspectTarget, searchQuery, showToast]);

  // 工具条挂到 BarOverlay 标题栏
  useEffect(() => {
    setTitlebarContent(
      <div className="mac-unified-controls">
        <div className="pick-combo" jade-region-no-drag="">
          <button
            type="button"
            className={`pick-combo__seg${pickMode === "drag" ? " is-picking" : ""}`}
            // 只绑 pointerdown：同时再挂 onClick 会立刻用「点选」模式重启拾取，
            // 把刚启动的拖动会话取消掉（旧版拖动探测失效的直接原因）。
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              void beginPick("drag");
            }}
            disabled={Boolean(pickMode) && pickMode !== "drag"}
            title="按住左键拖到目标窗口，松开即锁定（Esc 取消）"
          >
            <Crosshair size={13.5} strokeWidth={2.1} />
            <span>{pickMode === "drag" ? "拖动中…" : "拖动探测"}</span>
          </button>
          <span className="pick-combo__divider" />
          <button
            type="button"
            className={`pick-combo__seg${pickMode === "click" ? " is-picking" : ""}`}
            onClick={() => void beginPick("click")}
            disabled={Boolean(pickMode) && pickMode !== "click"}
            title="进入点选模式：移动鼠标到目标窗口后单击锁定（Esc 取消）"
          >
            <MousePointerClick size={13.5} strokeWidth={1.85} />
            <span>{pickMode === "click" ? "点选中…" : "点选"}</span>
          </button>
        </div>

        <div className="mac-search" jade-region-no-drag="">
          <Search size={12.5} className="mac-search__icon" />
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleJumpByQuery();
            }}
            placeholder="过滤窗口或输入句柄..."
          />
          {searchQuery ? (
            <button type="button" className="mac-search__clear" onClick={() => setSearchQuery("")} title="清除">
              <X size={11} />
            </button>
          ) : null}
        </div>

        <button
          type="button"
          className="mac-tb-btn"
          jade-region-no-drag=""
          onClick={(e) => {
            if (!hasJadeBridge()) return;
            const rect = e.currentTarget.getBoundingClientRect();
            optionsReqId.current += 1;
            void hostApi.showSelectMenu({
              items: [
                { value: "hideSelf", label: "探测时隐藏自身", checked: hideSelf },
                { value: "ignoreSelf", label: "探测时忽略自身", checked: ignoreSelf },
                { value: "includeHidden", label: "窗口树包含隐藏", checked: includeHidden },
                { value: "_sep", label: "", separator: true },
                { value: "preferHex", label: "优先十六进制 (HEX)", checked: preferHex },
                { value: "swappedLayout", label: "左右交换面板", checked: swappedLayout },
              ],
              mode: "menu",
              requestId: `spy-opt-${optionsReqId.current}`,
              context: { source: "spy-options" },
              x: Math.round(rect.left),
              y: Math.round(rect.bottom + 4),
            });
          }}
          title="探测与视图选项"
        >
          <SlidersHorizontal size={14} strokeWidth={1.8} />
        </button>
      </div>,
    );
    return () => setTitlebarContent(null);
  }, [
    beginPick,
    handleJumpByQuery,
    hideSelf,
    ignoreSelf,
    includeHidden,
    pickMode,
    preferHex,
    searchQuery,
    setTitlebarContent,
    swappedLayout,
  ]);

  return (
    <div className="spy-root">
      <div className={`spy-workspace${swappedLayout ? " is-swapped" : ""}`}>
        <aside className="spy-pane spy-pane--tree" style={{ width: `${treeWidth}px`, flex: "none" }}>
          <WindowTree
            windows={treeData?.windows ?? []}
            icons={treeData?.icons ?? {}}
            selectedHwnd={selectedHwnd}
            searchQuery={searchQuery}
            preferHex={preferHex}
            loading={loadingTree}
            onSelect={(hwnd) => void inspectTarget(hwnd)}
            onRefresh={() => void loadTree()}
          />
        </aside>

        <div
          className="spy-resizer"
          onMouseDown={() => {
            draggingSplit.current = true;
          }}
        />

        <main className="spy-pane spy-pane--inspector">
          <InspectorPanel
            detail={detail}
            preferHex={preferHex}
            onJumpHwnd={(hwnd) => void inspectTarget(hwnd)}
            onRefreshCurrent={() => {
              if (selectedHwnd) void inspectTarget(selectedHwnd);
            }}
            onToast={showToast}
          />
        </main>
      </div>

      {pickMode ? (
        <div className="picker-hud">
          <span className="picker-hud__dot" />
          {hoverInfo ? (
            <>
              <span className="mono" style={{ fontWeight: 600, color: "var(--accent-text)" }}>
                {preferHex ? hoverInfo.hwndHex : `${hoverInfo.hwnd} (${hoverInfo.hwndHex})`}
              </span>
              <span className="mono">{hoverInfo.className}</span>
              {hoverInfo.title ? <span>“{hoverInfo.title}”</span> : null}
              <span className="mono" style={{ color: "var(--text-3)" }}>
                ({hoverInfo.cursor.x}, {hoverInfo.cursor.y}) · {hoverInfo.rect.width}×{hoverInfo.rect.height}
              </span>
            </>
          ) : (
            <span>{pickMode === "drag" ? "松开左键锁定目标窗口" : "单击目标窗口锁定"}（Esc 取消）</span>
          )}
        </div>
      ) : null}

      <footer className="statusbar">
        <div className="statusbar__group">
          <span>{toast ?? "就绪 · Win32 深度子窗口探测引擎"}</span>
        </div>
        <div className="statusbar__group mono">
          {treeData ? (
            <span>
              顶层: {treeData.topLevelCount} · 总计: {treeData.totalCount}
            </span>
          ) : null}
          {detail ? (
            <span>
              当前: {detail.hwndHex} ({detail.hwnd})
            </span>
          ) : null}
        </div>
      </footer>
    </div>
  );
}
