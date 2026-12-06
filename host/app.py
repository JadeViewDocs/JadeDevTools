"""JadeDevTools main JadeView v3 host application."""
from __future__ import annotations

import argparse
import base64
from contextlib import nullcontext
import ctypes as C
import json
import mimetypes
import os
from pathlib import Path
import sys
import threading

from .dev import vite_frontend
from .jade_sdk import (
    IPC_CALLBACK,
    JadeRuntime,
    WindowFeatures,
    WindowOptions,
    WebViewSettings,
    JadeMenuPosition,
    build_menu_array,
    encode,
)
from .win32_spy import (
    Win32SpyEngine,
    ensure_no_activate,
    find_pid_window_covering,
    fmt_hwnd,
    virtual_screen,
)


def resolve_root() -> Path:
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parents[1]


ROOT = resolve_root()
# 单文件发行版把 runtime / web/dist 解压到临时目录，资源要从 _MEIPASS 取
BUNDLE_ROOT = Path(getattr(sys, "_MEIPASS", ROOT))

# set_window_backdrop 支持的材质（Windows 11 特性）
MATERIALS = ("default", "mica", "acrylic")
CHANNEL = "devtools"
APP_TITLE = "JadeDevTools"
APP_SIGNATURE = "jade-dev-tools-v1"
TITLEBAR_HEIGHT = 48
# JadeWindowFeatures.corner_radius：0 默认 / 1 小(4px) / 2 中(8px) / 3 大(16pt) / 4 加大(20pt)
WINDOW_CORNER_RADIUS = 3
LIGHT_BG = "#f5f5f7"
DARK_BG = "#1e1e22"
# 二维码图片的本地读写上限；base64 会让 IPC 正文膨胀约 1/3
MAX_FILE_BYTES = 12 * 1024 * 1024


def windows_system_dark() -> bool:
    if os.name != "nt":
        return False
    try:
        import winreg

        with winreg.OpenKey(
            winreg.HKEY_CURRENT_USER,
            r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
        ) as key:
            value, _ = winreg.QueryValueEx(key, "AppsUseLightTheme")
            return int(value) == 0
    except OSError:
        return False


class JadeDevToolsApp:
    def __init__(self, dll_path: Path, frontend: Path, data_dir: Path, *, dev_origin: str | None = None):
        self.native = JadeRuntime(dll_path)
        self.frontend = frontend
        self.data_dir = data_dir
        self.material = "default"  # 真正的值在 JadeView_init 之后从 YAML 读
        self.dev_origin = dev_origin
        self.ready = threading.Event()
        self.stopped = threading.Event()
        self.spy = Win32SpyEngine()
        self.main_window = 0
        self.webview_id = 0
        self.overlay_window = 0
        self.overlay_view = 0
        self.overlay_ready = False
        self.overlay_hwnd = 0
        self.overlay_screen: tuple[int, int, int, int] = (0, 0, 0, 0)
        self.entry = ""
        self.material = "default"
        self.tool_windows: list[int] = []
        self.tool_routes: dict[str, int] = {}
        self.webview_to_window: dict[int, int] = {}
        self._menu_context: dict | None = None
        self._menu_array: object | None = None
        self._app_icons: tuple[int, int] | None = None
        self.initialized = False
        self.topmost = False
        self.theme = "Dark" if windows_system_dark() else "Light"
        self._hide_self = False
        self.native.subscribe_app(self._on_app_event)
        self._bind_ipc()

    # ---- 生命周期 -------------------------------------------------------- #
    _QUIET_EVENTS = {"window-moved", "window-resized", "window-focused", "window-blurred"}

    def _on_app_event(self, event: dict):
        name = event.get("name")
        if name not in self._QUIET_EVENTS:
            print(f"[EVENT] {name} win={event.get('windowId')} main={self.main_window}", flush=True)
        if name == "app-ready":
            data = event.get("data")
            if isinstance(data, dict) and data.get("ok"):
                self.ready.set()
        elif name == "window-closed":
            closed = event.get("windowId")
            if isinstance(closed, int) and closed in self.tool_windows:
                self._forget_tool_window(closed)
                return
            if not self.main_window or closed == self.main_window:
                self.spy.stop_picker(notify=False)
                self.stopped.set()
        elif name == "window-all-closed":
            self.spy.stop_picker(notify=False)
            self.stopped.set()

    def _broadcast(self, event_type: str, data: dict) -> None:
        """推给所有窗口的 webview（主窗口 + 独立工具窗口）。"""
        for view in list(self.webview_to_window.keys()):
            try:
                self._push_to(view, event_type, data)
            except Exception as exc:
                print(f"[EVENT] broadcast {event_type} -> {view} failed: {exc}", flush=True)

    def _push(self, event_type: str, data: dict) -> bool:
        return self._push_to(self.webview_id, event_type, data)

    def _push_to(self, webview_id: int, event_type: str, data: dict) -> bool:
        """向指定 WebView 推事件。失败时打印原因，不再静默吞掉。"""
        if not webview_id:
            return False
        payload = json.dumps(data, ensure_ascii=False)
        queued = self.native.lib.send_ipc_message(webview_id, encode(event_type), encode(payload))
        if not queued:
            try:
                reason = self.native.error_text()
            except Exception:
                reason = "unknown"
            print(f"[EVENT] push {event_type} -> view {webview_id} failed: {reason}", flush=True)
            return False
        return True

    def _apply_window_theme(self, theme_pref: str):
        if theme_pref == "system":
            resolved = "Dark" if windows_system_dark() else "Light"
        elif theme_pref == "dark":
            resolved = "Dark"
        else:
            resolved = "Light"
        self.theme = resolved
        if not self.main_window:
            return resolved
        self._apply_theme_to(self.main_window)
        return resolved

    def supports_material(self) -> bool:
        """背景材质是 Windows 11 的特性，直接用 runtime 的判断，不自己解析版本号。"""
        try:
            return bool(self.native.lib.is_windows_11())
        except Exception:
            return False

    def _apply_material(self, material: str) -> str:
        """切换 DWM 背景材质；材质模式下窗口底色必须透明，否则会盖住云母/亚克力。"""
        self.material = material
        windows = [window for window in [self.main_window, *self.tool_windows] if window]
        solid = DARK_BG if self.theme == "Dark" else LIGHT_BG
        background = "#00000000" if material != "default" else solid
        for window in windows:
            try:
                self.native.lib.set_window_backdrop(window, encode(material))
                self.native.lib.set_window_background_color(window, encode(background))
            except Exception as exc:
                print(f"[MATERIAL] apply {material} to {window} failed: {exc}", flush=True)
        self.native.yaml_set_value("jade-devtools", "window.material", material)
        self._broadcast("material-changed", {"material": material})
        print(f"[MATERIAL] {material} windows={len(windows)}", flush=True)
        return material

    def _apply_theme_to(self, window_id: int) -> None:
        """把当前主题套到任意窗口上（主窗口和独立工具窗口共用）。"""
        resolved = self.theme
        # 材质模式下窗口底色必须保持透明，否则主题重刷会把云母/亚克力盖住
        bg = "#00000000" if self.material != "default" else (DARK_BG if resolved == "Dark" else LIGHT_BG)
        fg = "#f5f5f7" if resolved == "Dark" else "#1d1d1f"
        hover_bg = "rgba(255,255,255,0.08)" if resolved == "Dark" else "rgba(0,0,0,0.06)"
        self.native.lib.set_window_theme(window_id, encode(resolved))
        self.native.lib.set_window_background_color(window_id, encode(bg))
        self.native.lib.set_titlebar_style(
            window_id,
            TITLEBAR_HEIGHT,
            None,
            encode(fg),
            encode("rgba(0,0,0,0)"),
            encode(hover_bg),
            encode(fg),
        )

    def _restore_self(self) -> None:
        if self._hide_self and self.main_window:
            self._hide_self = False
            self.native.lib.set_window_visible(self.main_window, 1)
            self.native.lib.set_window_focus(self.main_window)

    # ---- 透明覆盖窗（探测时的扩散边框由它渲染） --------------------------- #
    def _create_overlay(self, entry: str) -> None:
        """全屏、透明、无边框、置顶、鼠标穿透、不抢焦点的覆盖窗。

        尺寸直接按虚拟屏的像素值传，DPI 换算交给页面（CSS 像素 = 物理/devicePixelRatio），
        宿主这边不做任何缩放计算。
        """
        try:
            vx, vy, vw, vh = virtual_screen()
            options = WindowOptions(
                title="",
                width=vw,
                height=vh,
                x=vx,
                y=vy,
                resizable=0,
                noframe=1,
                title_bar_style="hidden",
                transparent=1,
                background_color="#00000000",
                always_on_top=1,
                minimizable=0,
                maximizable=0,
                focus=0,
                hide_window=1,
                skip_taskbar=1,
                no_activate=1,
                theme=self.theme,
            )
            settings = WebViewSettings(
                devtools=1,
                allow_right_click=0,
                background_color="#00000000",
                cors_allowed_origins=self.dev_origin or "*",
                postmessage_allowed_origins=self.dev_origin or "*",
            )
            url = f"{entry}/index.html?overlay=1&theme={self.theme.lower()}"
            window = self.native.accepted(
                "create_webview_window",
                encode(url),
                0,
                C.byref(options),
                C.byref(settings),
                C.byref(WindowFeatures()),
            )
            self.overlay_window = window
            self.overlay_view = self.native.accepted("get_default_webview", window)
            # 属性里已经带了，这里显式再设一次：不激活（不抢焦点）/ 不进任务栏 / 置顶。
            # 注意**不要**设 ignore_cursor_events：光标隐藏与拾取都靠覆盖窗自己
            # （页面里 cursor: none），穿透了就收不到 WM_SETCURSOR。
            for name in (
                "set_window_no_activate",
                "set_window_skip_taskbar",
                "set_window_always_on_top",
            ):
                fn = getattr(self.native.lib, name, None)
                if fn is None:
                    print(f"[OVERLAY] {name} 不可用（runtime 未导出）", flush=True)
                    continue
                try:
                    fn(window, 1)
                except Exception as exc:
                    print(f"[OVERLAY] {name} failed: {exc}", flush=True)
            try:
                self.native.lib.set_window_level(window, encode("topmost"))
            except Exception:
                pass

            print(
                f"[OVERLAY] win={window} view={self.overlay_view} screen={vw}x{vh}@{vx},{vy}",
                flush=True,
            )
            threading.Thread(target=self._overlay_setup, args=(window, self.overlay_view), daemon=True).start()
        except Exception as exc:
            print(f"[OVERLAY] disabled: {exc}", flush=True)
            self.overlay_window = 0
            self.overlay_view = 0

    def _overlay_setup(self, window: int, view: int) -> None:
        try:
            self.native.wait_ready("window", window, 15)
            self.native.wait_ready("webview", view, 15)
        except Exception as exc:
            print(f"[OVERLAY] 覆盖窗未就绪，探测时将没有边框提示: {exc}", flush=True)
            return

        vx, vy, vw, vh = virtual_screen()
        self.overlay_screen = (vx, vy, vw, vh)
        # 覆盖窗是自家进程的窗口，必须排除在命中/枚举之外；顺手补上不抢焦点样式
        hwnd = find_pid_window_covering(os.getpid(), vx, vy, vw, vh)
        if hwnd:
            self.overlay_hwnd = hwnd
            ensure_no_activate(hwnd)
            self.spy.picker.register_ignored(hwnd)
        print(f"[OVERLAY] ready hwnd={fmt_hwnd(hwnd)} screen={self.overlay_screen}", flush=True)

        self.overlay_ready = True
        self.spy.picker.attach_overlay(self._show_overlay, self._push_overlay)

    # ---- 侧边栏右键菜单 -------------------------------------------------- #
    def _show_nav_menu(self, payload: dict, source_view: int) -> bool:
        """用 JadeView 原生菜单弹出导航项右键菜单。"""
        route = str(payload.get("route", ""))
        label = str(payload.get("label", ""))
        if not route:
            return False
        self._menu_context = {
            "route": route,
            "label": label,
            "view": source_view or self.webview_id,
        }
        items = [
            {"id": "open", "label": f"打开 {label or route}"},
            {"id": "open-window", "label": "以独立窗口打开"},
            {"id": "sep", "kind": 2},
            {"id": "copy-route", "label": "复制路由"},
        ]
        array, count, keepalive = build_menu_array(items)
        # 数组和字符串都要保引用，否则 ctypes 回收后原生侧读到野指针
        self._menu_array = (array, keepalive)
        window_id = self.webview_to_window.get(source_view, self.main_window)
        ok = self.native.lib.jade_menu_popup(window_id, array, count, None)
        if not ok:
            print(f"[MENU] popup failed: {self.native.error_text()}", flush=True)
        else:
            print(f"[MENU] popup win={window_id} route={route} items={count}", flush=True)
        return bool(ok)

    def _show_select_menu(self, payload: dict, source_view: int) -> bool:
        """通用原生选择菜单：前端给选项，宿主弹 radio 菜单并回推选中值。

        菜单项 id 用选项索引而非 value —— JadeView 要求 id 非空且唯一，而
        「内置服务器」这类选项的 value 是空串，直接用会被判为非法菜单。
        """
        raw_items = payload.get("items")
        if not isinstance(raw_items, list) or not raw_items:
            return False
        request_id = str(payload.get("requestId", ""))
        options = []
        for raw in raw_items:
            if isinstance(raw, dict):
                options.append({
                    "value": str(raw.get("value", "")),
                    "label": str(raw.get("label", "")),
                    "accelerator": str(raw.get("accelerator", "")),
                    "separator": bool(raw.get("separator", False)),
                    "disabled": bool(raw.get("disabled", False)),
                    "danger": bool(raw.get("danger", False)),
                    "checkable": "checked" in raw,
                    "checked": bool(raw.get("checked", False)),
                    "icon_codepoint": int(raw.get("iconCodepoint", 0) or 0),
                    "submenu": bool(raw.get("submenu", False)),
                    # 子项用 value 指向父项（前端不必知道索引），宿主再映射成 id
                    "parent": str(raw.get("parent", "")),
                })
        if not options:
            return False
        selected = str(payload.get("selected", ""))
        # 默认 radio 单选（NTP 服务器）；右键菜单传 mode="menu" 用普通命令项，
        # 并用 separator 标记分隔行。
        mode = str(payload.get("mode", "select"))
        items = []
        # value -> 索引，用于把子项的 parent（value）解析成父项 id
        index_by_value = {
            option["value"]: index
            for index, option in enumerate(options)
            if option["value"]
        }
        for index, option in enumerate(options):
            if option.get("separator"):
                items.append({"id": str(index), "kind": 2})  # separator
                continue
            if option.get("submenu"):
                kind = 1  # submenu
            elif mode == "menu" and option.get("checkable"):
                kind = 3  # checkbox
            else:
                kind = 0 if mode == "menu" else 4
            flags = 0
            if (mode == "select" and option["value"] == selected) or (kind in (3, 4) and option.get("checked")):
                flags = 2
            if option.get("disabled"):
                flags |= 1
            if option.get("danger"):
                flags |= 4
            entry = {
                "id": str(index),
                "label": option["label"] or option["value"] or f"选项 {index}",
                "kind": kind,
                "flags": flags,
                "icon_codepoint": option.get("icon_codepoint", 0),
            }
            if option.get("accelerator"):
                entry["accelerator"] = option["accelerator"]
            parent = option.get("parent", "")
            if parent:
                parent_index = index_by_value.get(parent)
                if parent_index is not None:
                    entry["parent_id"] = str(parent_index)
            items.append(entry)
        array, count, keepalive = build_menu_array(items)
        self._menu_array = (array, keepalive)
        self._menu_context = {
            "kind": "select",
            "mode": mode,
            "options": options,
            "requestId": request_id,
            "view": source_view or self.webview_id,
            "context": payload.get("context", {}),
        }
        window_id = self.webview_to_window.get(source_view, self.main_window)
        position = None
        x, y = payload.get("x"), payload.get("y")
        if isinstance(x, (int, float)) and isinstance(y, (int, float)):
            position = JadeMenuPosition(int(x), int(y))
        ok = self.native.lib.jade_menu_popup(
            window_id, array, count, C.byref(position) if position else None
        )
        if not ok:
            print(f"[MENU] select popup failed: {self.native.error_text()}", flush=True)
        return bool(ok)

    def _handle_menu_command(self, item_id: str | None) -> None:
        print(f"[MENU] command item={item_id!r}", flush=True)
        context = self._menu_context
        if not context or not item_id:
            return
        if context.get("kind") == "select":
            try:
                index = int(item_id)
            except ValueError:
                return
            options = context.get("options", [])
            if 0 <= index < len(options):
                result = dict(context.get("context", {}))
                result["requestId"] = context.get("requestId", "")
                result["value"] = options[index]["value"]
                self._push_to(context["view"], "select-menu-result", result)
            return
        if item_id == "open":
            self._push_to(context["view"], "nav-open", {"route": context["route"]})
        elif item_id == "open-window":
            self._open_tool_window(context["route"], context["label"])
        elif item_id == "copy-route":
            self.native.lib.clipboard_write_text(encode(context["route"]))

    def _resolve_window_hwnd(self, window_id: int) -> int:
        if os.name != "nt" or not window_id:
            return 0
        try:
            buf = C.create_string_buffer(1024)
            if self.native.lib.get_window_bounds(window_id, buf, len(buf)) > 0:
                bounds = json.loads(buf.value.decode("utf-8"))
                x = int(bounds.get("x", 0))
                y = int(bounds.get("y", 0))
                w = int(bounds.get("width", 0))
                h = int(bounds.get("height", 0))
                hwnd = find_pid_window_covering(os.getpid(), x + w // 2, y + min(24, max(4, h // 4)))
                if hwnd:
                    return hwnd
        except Exception:
            pass
        return int(C.windll.user32.GetForegroundWindow() or 0)

    def _perform_window_action(self, window_id: int, op: str) -> bool:
        if not window_id:
            return False
        if op == "minimize":
            return bool(self.native.lib.minimize_window(window_id))
        if op == "close":
            return bool(self.native.lib.close_window(window_id))
        hwnd = self._resolve_window_hwnd(window_id)
        if op == "restore":
            if hwnd and C.windll.user32.IsZoomed(hwnd):
                return bool(self.native.lib.toggle_maximize_window(window_id))
            return True
        if op == "maximize":
            if not hwnd or not C.windll.user32.IsZoomed(hwnd):
                return bool(self.native.lib.toggle_maximize_window(window_id))
            return True
        return False

    def _apply_window_icon(self, window_id: int) -> None:
        if os.name != "nt" or not window_id:
            return
        icon_path = BUNDLE_ROOT / "app-icon.ico"
        if not icon_path.is_file():
            return
        hwnd = self._resolve_window_hwnd(window_id)
        if not hwnd:
            return
        if self._app_icons is None:
            user32 = C.windll.user32
            user32.LoadImageW.argtypes = [C.c_void_p, C.c_wchar_p, C.c_uint, C.c_int, C.c_int, C.c_uint]
            user32.LoadImageW.restype = C.c_void_p
            IMAGE_ICON = 1
            LR_LOADFROMFILE = 0x0010
            big = user32.LoadImageW(None, str(icon_path), IMAGE_ICON, 32, 32, LR_LOADFROMFILE) or 0
            small = user32.LoadImageW(None, str(icon_path), IMAGE_ICON, 16, 16, LR_LOADFROMFILE) or 0
            self._app_icons = (int(big), int(small))
        big, small = self._app_icons
        WM_SETICON = 0x0080
        if big:
            C.windll.user32.SendMessageW(hwnd, WM_SETICON, 1, big)
        if small:
            C.windll.user32.SendMessageW(hwnd, WM_SETICON, 0, small)

    def _forget_tool_window(self, window_id: int) -> None:
        """独立窗口关闭后注销路由，让主窗口恢复渲染。幂等。"""
        if not window_id or window_id not in self.tool_windows:
            return
        self.tool_windows.remove(window_id)
        for route, window in list(self.tool_routes.items()):
            if window == window_id:
                del self.tool_routes[route]
        self.webview_to_window = {view: win for view, win in self.webview_to_window.items() if win != window_id}
        self._push_detached()
        print(f"[MENU] 独立窗口关闭 win={window_id} 剩余={list(self.tool_routes)}", flush=True)

    def _push_detached(self) -> None:
        """告诉主窗口：这些路由已经独立出去了，不要再渲染。"""
        self._push_to(self.webview_id, "standalone-state", {"routes": list(self.tool_routes.keys())})

    def _open_tool_window(self, route: str, label: str) -> None:
        """把某个工具单独开一个窗口（同一个前端，用 hash 直达对应路由）。"""
        if not self.entry:
            return
        existing = self.tool_routes.get(route)
        if existing:
            # 已经开着就聚焦，不重复开第二个（否则状态又会打架）
            self.native.lib.set_window_visible(existing, 1)
            self.native.lib.set_window_focus(existing)
            return
        bg = DARK_BG if self.theme == "Dark" else LIGHT_BG
        url = (
            f"{self.entry}/index.html?theme={self.theme.lower()}"
            f"&material={self.material}&standalone=1#{route}"
        )
        options = WindowOptions(
            title=label or APP_TITLE,
            width=1100,
            height=760,
            min_width=760,
            min_height=520,
            title_bar_style="BarOverlay",
            theme=self.theme,
            transparent=1,
            background_color="#00000000" if self.material != "default" else bg,
            titlebar_back=0,
            titlebar_refresh=0,
            titlebar_icon=0,
            use_page_icon=1,
        )
        settings = WebViewSettings(
            devtools=1,
            allow_right_click=1,
            background_color="#00000000",
            cors_allowed_origins=self.dev_origin or "*",
            postmessage_allowed_origins=self.dev_origin or "*",
        )
        try:
            window = self.native.accepted(
                "create_webview_window",
                encode(url),
                0,
                C.byref(options),
                C.byref(settings),
                C.byref(WindowFeatures(corner_radius=WINDOW_CORNER_RADIUS)),
            )
        except Exception as exc:
            print(f"[MENU] 新建窗口失败: {exc}", flush=True)
            return
        view = self.native.accepted("get_default_webview", window)
        self.tool_windows.append(window)
        self.tool_routes[route] = window
        self.webview_to_window[view] = window
        self._apply_theme_to(window)
        self._apply_window_icon(window)
        if self.material != "default":
            self.native.lib.set_window_backdrop(window, encode(self.material))
            self.native.lib.set_window_background_color(window, encode("#00000000"))
        if self.topmost:
            self.native.lib.set_window_always_on_top(window, 1)
        self._push_detached()
        print(f"[MENU] 独立窗口 win={window} route={route}", flush=True)

    def _show_overlay(self, visible: bool) -> None:
        if not self.overlay_window or not self.overlay_ready:
            return
        if not self.native.lib.set_window_visible(self.overlay_window, 1 if visible else 0):
            print(f"[OVERLAY] set_window_visible({1 if visible else 0}) failed", flush=True)
            return
        if visible:
            self.native.lib.set_window_always_on_top(self.overlay_window, 1)
            # runtime 在显示窗口时会把 tao 记住的样式重新套一遍，NOACTIVATE 会丢，
            # 所以每次显示后再补一次（否则点覆盖窗会把焦点抢走）。
            if self.overlay_hwnd:
                ensure_no_activate(self.overlay_hwnd)
        if os.environ.get("JADE_SPY_DEBUG"):
            print(f"[OVERLAY] visible={1 if visible else 0}", flush=True)

    def _push_overlay(self, payload: dict) -> None:
        if not self.overlay_view or not self.overlay_ready:
            return
        data = dict(payload)
        # 指针位置走独立事件，省得每帧都带一份矩形
        event = "spy-cursor" if data.get("kind") == "cursor" else "spy-overlay"
        data["screen"] = list(self.overlay_screen)
        self._push_to(self.overlay_view, event, data)

    # ---- IPC ------------------------------------------------------------- #
    def _bind_ipc(self):
        @IPC_CALLBACK
        def on_invoke(source: int, raw: bytes):
            action = "?"
            try:
                payload = json.loads(raw.decode("utf-8")) if raw else {}
                if not isinstance(payload, dict):
                    raise ValueError("Payload must be a JSON object")
                action = str(payload.get("action"))
                print(f"[IPC] -> {action}", flush=True)
                result = self._dispatch(source, payload)
                response = {"ok": True, "result": result}
            except Exception as exc:
                print(f"[IPC] <- {action} ERR: {exc}", flush=True)
                response = {"ok": False, "error": str(exc)}
            return self.native.lib.jade_text_create(encode(json.dumps(response, ensure_ascii=False)))

        self.native.callbacks.append(on_invoke)
        self._on_invoke = on_invoke

        @IPC_CALLBACK
        def on_closed(source: int, _raw: bytes):
            print(f"[JADE_ON] closed source={source} main={self.main_window}", flush=True)
            # window-closed 走的是 jade_on，不会进 _on_app_event，独立窗口的注销必须在这里做
            self._forget_tool_window(int(source))
            if not self.main_window or source == 0 or source == self.main_window:
                self.spy.stop_picker(notify=False)
                self.stopped.set()
            return None

        self.native.callbacks.append(on_closed)
        self._on_closed = on_closed

    def _dispatch(self, _source: int, payload: dict):
        # 直接在 JadeView 的 GUI 线程同步执行：不套线程池。旧实现用
        # worker + result() 把 GUI 线程卡住，而 worker 里又调 set_window_visible，
        # 两边互等 → 勾选「拖动时隐藏自身」必定假死。
        action = payload.get("action")
        if action == "app.info":
            return {
                "title": APP_TITLE,
                "version": "0.1.0",
                "detached": list(self.tool_routes.keys()),
                "material": self.material,
                "materialsSupported": self.supports_material(),
                "jadeVersion": self.native.text("jadeview_version"),
                "webviewVersion": self.native.text("get_webview_version"),
                "windowId": self.main_window,
                "webviewId": self.webview_id,
                "theme": self.theme.lower(),
                "topmost": self.topmost,
                "pid": os.getpid(),
                "titlebarHeight": TITLEBAR_HEIGHT,
            }
        if action == "app.theme":
            pref = str(payload.get("theme", "system")).lower()
            resolved = self._apply_window_theme(pref)
            for window in list(self.tool_windows):
                try:
                    self._apply_theme_to(window)
                except Exception:
                    pass
            # 窗口的原生外观变了，各窗口里的前端状态也要跟上（开关高亮、data-theme）
            self._broadcast("theme-changed", {"pref": pref, "theme": resolved.lower()})
            return {"theme": resolved.lower()}
        if action == "app.devtools":
            if self.webview_id:
                self.native.lib.open_devtools(self.webview_id)
            return True
        if action == "app.material":
            material = str(payload.get("material", "default")).lower()
            if material not in MATERIALS:
                raise ValueError(f"未知背景材质：{material}")
            if material != "default" and not self.supports_material():
                raise ValueError("系统背景材质需要 Windows 11")
            self._apply_material(material)
            return {"material": self.material}
        if action == "app.topmost":
            self.topmost = bool(payload.get("topmost", not self.topmost))
            if self.main_window:
                self.native.lib.set_window_always_on_top(self.main_window, 1 if self.topmost else 0)
            return {"topmost": self.topmost}
        if action == "app.toolFocus":
            window = self.tool_routes.get(str(payload.get("route", "")))
            if window:
                self.native.lib.set_window_visible(window, 1)
                self.native.lib.set_window_focus(window)
            return bool(window)
        if action == "app.toolClose":
            window = self.tool_routes.get(str(payload.get("route", "")))
            if window:
                self.native.lib.close_window(window)
            return bool(window)
        if action == "app.navMenu":
            return self._show_nav_menu(payload, _source)
        if action == "app.selectMenu":
            return self._show_select_menu(payload, _source)
        if action == "app.windowState":
            window_id = self.webview_to_window.get(_source, self.main_window)
            hwnd = self._resolve_window_hwnd(window_id)
            return {"maximized": bool(hwnd and C.windll.user32.IsZoomed(hwnd))}
        if action == "app.windowAction":
            window_id = self.webview_to_window.get(_source, self.main_window)
            return self._perform_window_action(window_id, str(payload.get("op", "")))
        if action == "app.clipboard":
            write = getattr(self.native.lib, "clipboard_write_text", None)
            if write is None:
                raise ValueError("当前 JadeView runtime 不支持剪贴板写入")
            text = str(payload.get("text", ""))
            if not write(encode(text)):
                raise ValueError("写入剪贴板失败")
            return True
        if action == "time.ntp":
            # NTP 查询最坏阻塞 4s（JadeView 内部并发查询 8 台服务器），
            # _dispatch 跑在 GUI 线程，绝不能同步调用，否则整个界面假死。
            request_id = str(payload.get("requestId", ""))
            server = str(payload.get("server", "") or "")
            ntp = getattr(self.native.lib, "jade_ntp_now", None)
            if ntp is None:
                raise ValueError("当前 JadeView runtime 不支持 NTP 网络时间")

            def query(target_view: int, rid: str, host: str) -> None:
                try:
                    # 传空指针走内置服务器列表；非空则只查指定服务器
                    ms = ntp(encode(host) if host else None)
                    if ms is None or ms <= 0:
                        raise ValueError("NTP 查询失败或网络不可达")
                    result = {"ok": True, "utcMs": int(ms), "server": host or "内置服务器"}
                except Exception as exc:
                    result = {"ok": False, "error": str(exc), "server": host or "内置服务器"}
                try:
                    self._push_to(target_view, "ntp-result", {"requestId": rid, **result})
                except Exception as exc:
                    print(f"[NTP] push result failed: {exc}", flush=True)

            source_view = _source or self.webview_id
            threading.Thread(target=query, args=(source_view, request_id, server), daemon=True).start()
            return {"started": True, "requestId": request_id}

        if action == "file.readBase64":
            path = Path(str(payload.get("path", ""))).expanduser()
            if not path.is_file():
                raise ValueError(f"文件不存在：{path}")
            size = path.stat().st_size
            max_bytes = int(payload.get("maxBytes", MAX_FILE_BYTES))
            if size > max_bytes:
                raise ValueError(f"文件过大（{size / 1024 / 1024:.1f} MB），上限 {max_bytes / 1024 / 1024:.0f} MB")
            data = path.read_bytes()
            mime = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
            return {
                "name": path.name,
                "mime": mime,
                "size": len(data),
                "data": base64.b64encode(data).decode("ascii"),
            }
        if action == "file.writeBase64":
            path = Path(str(payload.get("path", ""))).expanduser()
            raw = base64.b64decode(str(payload.get("data", "")), validate=True)
            if len(raw) > MAX_FILE_BYTES:
                raise ValueError(f"内容过大（{len(raw) / 1024 / 1024:.1f} MB），上限 {MAX_FILE_BYTES / 1024 / 1024:.0f} MB")
            path.write_bytes(raw)
            return {"path": str(path), "size": len(raw)}

        if action == "file.writeBatch":
            base_dir = Path(str(payload.get("dir", ""))).expanduser().resolve()
            entries = payload.get("files")
            if not isinstance(entries, list) or not entries:
                raise ValueError("缺少要导出的文件列表")
            base_dir.mkdir(parents=True, exist_ok=True)
            written = []
            for entry in entries:
                if not isinstance(entry, dict):
                    continue
                rel = str(entry.get("relPath", "")).lstrip("/\\")
                if not rel:
                    continue
                target = (base_dir / rel).resolve()
                if target != base_dir and base_dir not in target.parents:
                    raise ValueError(f"非法路径：{rel}")
                raw = base64.b64decode(str(entry.get("data", "")), validate=True)
                if len(raw) > MAX_FILE_BYTES:
                    raise ValueError(f"文件过大：{rel}")
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(raw)
                written.append({"path": str(target), "size": len(raw)})
            return {"dir": str(base_dir), "count": len(written)}

        if action == "spy.tree":
            return self.spy.get_window_tree(
                include_hidden=bool(payload.get("includeHidden", True)),
                max_depth=int(payload.get("maxDepth", 16)),
            )
        if action == "spy.inspect":
            return self.spy.inspect_window(int(str(payload["hwnd"]), 0))
        if action == "spy.summary":
            return self.spy.summary(int(str(payload["hwnd"]), 0))
        if action == "spy.picker_state":
            return {"active": self.spy.picker.active}
        if action == "spy.start_picker":
            mode = str(payload.get("mode", "click"))
            hide_self = bool(payload.get("hideSelf", False))
            include_hidden = bool(payload.get("includeHidden", False))
            ignore_self = bool(payload.get("ignoreSelf", True))

            if hide_self and self.main_window:
                self._hide_self = True
                self.native.lib.set_window_visible(self.main_window, 0)

            def on_hover(summary: dict):
                try:
                    detail = self.spy.summary(int(summary["hwnd"]))
                except Exception:
                    return
                detail["rect"] = summary.get("rect") or detail.get("rect")
                detail["cursor"] = summary.get("cursor") or {"x": 0, "y": 0}
                self._push("spy-hover", detail)

            def on_picked(hwnd: int):
                self._restore_self()
                self._push("spy-picker-state", {"active": False, "reason": "picked"})
                try:
                    detail = self.spy.inspect_window(hwnd)
                except Exception as exc:
                    self._push("spy-cancelled", {"reason": str(exc)})
                    return
                self._push("spy-picked", {"hwnd": hwnd, "detail": detail})

            def on_cancelled(reason: str):
                self._restore_self()
                self._push("spy-picker-state", {"active": False, "reason": reason})
                self._push("spy-cancelled", {"reason": reason})

            self.spy.start_picker(
                mode=mode,
                include_hidden=include_hidden,
                ignore_self=ignore_self,
                on_hover=on_hover,
                on_picked=on_picked,
                on_cancelled=on_cancelled,
            )
            self._push("spy-picker-state", {"active": True, "mode": mode})
            return {"active": True, "mode": mode}
        if action == "spy.stop_picker":
            self.spy.stop_picker()
            self._restore_self()
            # 会话可能已经自行结束（取消事件丢失时前端会卡在「点选中」），
            # 这里无条件回一次状态，保证任何取消操作都能让页面恢复
            self._push("spy-picker-state", {"active": False, "reason": "stopped"})
            return True
        if action == "spy.action":
            return self.spy.perform_action(
                int(str(payload["hwnd"]), 0),
                str(payload["subAction"]),
                payload.get("params") or {},
            )
        if action == "spy.cursor":
            x, y = self.spy.cursor_position()
            hovered = self.spy.window_at(x, y)
            summary = self.spy.summary(hovered) if hovered else None
            return {
                "x": x,
                "y": y,
                "hwnd": hovered,
                "hwndHex": fmt_hwnd(hovered),
                "className": summary["className"] if summary else "",
                "title": summary["title"] if summary else "",
            }
        raise ValueError(f"Unknown action: {action}")

    # ---- 启动 ------------------------------------------------------------ #
    def start(self):
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.native.accepted(
            "JadeView_init", 1, None, encode(str(self.data_dir)), encode(APP_TITLE), encode(APP_SIGNATURE), 0
        )
        self.initialized = True
        if not self.ready.wait(30):
            raise RuntimeError("JadeView 未在规定时间内触发 app-ready")

        self.native.accepted("register_ipc_handler", encode(CHANNEL), self._on_invoke)
        @IPC_CALLBACK
        def on_menu_command(_source: int, raw: bytes):
            if not raw:
                return None
            try:
                payload = json.loads(raw.decode("utf-8", "replace"))
            except ValueError:
                return None
            self._handle_menu_command(payload.get("item_id"))
            return None

        self.native.callbacks.append(on_menu_command)
        self._on_menu_command = on_menu_command
        self.native.accepted("jade_on", encode("menu-command"), on_menu_command)
        self.native.accepted("jade_on", encode("window-closed"), self._on_closed)
        self.native.accepted("jade_on", encode("window-all-closed"), self._on_closed)

        if self.dev_origin:
            entry = self.dev_origin
        else:
            buf = C.create_string_buffer(1024)
            self.native.accepted("set_protocol_service_path", encode(str(self.frontend)), buf, len(buf), 0)
            entry = buf.value.decode("utf-8")

        self.entry = entry
        # 材质存在 JadeView 的 YAML 里（data_directory 下），必须在 init 之后读。
        # 首次启动默认亚克力；Windows 11 以下不支持 DWM 材质，只能用默认底色。
        stored = self.native.yaml_get_value("jade-devtools", "window.material")
        supports = self.supports_material()
        default_material = "acrylic" if supports else "default"
        self.material = stored if stored in MATERIALS else default_material
        bg = DARK_BG if self.theme == "Dark" else LIGHT_BG
        if self.material != "default" and not supports:
            print(f"[MATERIAL] 当前系统不支持 {self.material}，回退 default", flush=True)
            self.material = "default"
        url = (
            f"{entry}/index.html?theme={self.theme.lower()}&material={self.material}"
        )

        options = WindowOptions(
            title=APP_TITLE,
            width=1380,
            height=860,
            min_width=980,
            min_height=620,
            title_bar_style="BarOverlay",
            theme=self.theme,
            # 材质（云母/亚克力）要靠 DWM 绘制，窗口必须是透明路径；
            # 默认态由页面画满底色，所以看起来和不透明窗口一样
            transparent=1,
            background_color="#00000000" if self.material != "default" else bg,
            background_material=self.material if self.material != "default" else None,
            titlebar_back=0,
            titlebar_refresh=0,
            titlebar_icon=0,
            use_page_icon=1,
        )
        settings = WebViewSettings(
            devtools=1,
            allow_right_click=1,
            # WebView 自己那层底色必须透明，否则会盖在 DWM 材质上面
            background_color="#00000000",
            cors_allowed_origins=self.dev_origin or "*",
            postmessage_allowed_origins=self.dev_origin or "*",
        )
        features = WindowFeatures(auto_save_state=True, corner_radius=WINDOW_CORNER_RADIUS)

        self.main_window = self.native.accepted(
            "create_webview_window", encode(url), 0, C.byref(options), C.byref(settings), C.byref(features)
        )
        self.native.subscribe_window(self.main_window, self._on_app_event)
        self.webview_id = self.native.accepted("get_default_webview", self.main_window)
        self.webview_to_window[self.webview_id] = self.main_window
        self._apply_window_theme(self.theme.lower())
        self.native.wait_ready("window", self.main_window)
        self._apply_window_icon(self.main_window)
        self.native.wait_ready("webview", self.webview_id)
        self._apply_window_theme(self.theme.lower())
        self._create_overlay(entry)

    def close(self):
        self.spy.stop_picker(notify=False)
        for window in list(self.tool_windows):
            try:
                self.native.lib.close_window(window)
            except Exception:
                pass
        self.tool_windows.clear()
        if self.overlay_window:
            try:
                self.native.lib.set_window_visible(self.overlay_window, 0)
                self.native.lib.close_window(self.overlay_window)
            except Exception:
                pass
            self.overlay_window = 0
            self.overlay_view = 0
        self.spy.close()
        if self.initialized:
            for _ in range(5):
                if self.native.lib.jadeview_exit_wait(1000) == 1:
                    break


def find_dll(cli_dll: Path | None) -> Path:
    candidates = [
        cli_dll,
        BUNDLE_ROOT / "runtime" / "JadeView.dll",
        Path(r"D:\nodejsApp\jadeview-next-playground\dist\runtime\JadeView.dll"),
    ]
    for path in candidates:
        if path and path.is_file():
            return path.resolve()
    raise FileNotFoundError("未找到 JadeView.dll")


def main() -> int:
    parser = argparse.ArgumentParser(description=APP_TITLE)
    parser.add_argument("--dll", type=Path, help="Path to JadeView.dll")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--frontend", type=Path, default=BUNDLE_ROOT / "web" / "dist")
    group.add_argument("--dev", nargs="?", const="", metavar="URL")
    parser.add_argument("--data", type=Path)
    args = parser.parse_args()

    dll_path = find_dll(args.dll)
    if args.dev is None and not (args.frontend / "index.html").is_file():
        raise FileNotFoundError(f"未找到前端构建产物: {args.frontend}，请先运行 npm run build 或使用 --dev")

    data_dir = (args.data or (ROOT / (".data" if args.dev is None else ".data/dev"))).resolve()
    server = nullcontext((None, None)) if args.dev is None else vite_frontend(ROOT, args.dev)
    with server as (origin, process):
        app = JadeDevToolsApp(dll_path, args.frontend.resolve(), data_dir, dev_origin=origin)
        try:
            app.start()
            while not app.stopped.wait(0.4):
                if process is not None and process.poll() is not None:
                    raise RuntimeError(f"Vite 已退出，退出码 {process.returncode}")
        except KeyboardInterrupt:
            pass
        finally:
            app.close()
    return 0
