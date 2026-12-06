"""JadeView v3 C-API ctypes bindings for JadeDevTools."""
from __future__ import annotations

import ctypes as C
import json
import os
import time

ABI_VERSION = 0x00030003
CALLBACK = C.WINFUNCTYPE if os.name == "nt" else C.CFUNCTYPE

U32, U64, I32, TXT = C.c_uint32, C.c_uint64, C.c_int32, C.c_char_p


class AbiInfo(C.Structure):
    _fields_ = [
        ("abi_version", U32),
        ("pointer_bits", U32),
        ("window_options_size", U32),
        ("webview_settings_size", U32),
    ]


class Event(C.Structure):
    _fields_ = [
        ("event_type", U32),
        ("source_kind", U32),
        ("source_id", U64),
        ("window_id", U32),
        ("webview_id", U32),
        ("sequence", U64),
        ("request_id", U64),
        ("flags", U32),
        ("state", U32),
        ("error_code", I32),
        ("name", TXT),
        ("data", C.c_void_p),
        ("data_size", C.c_size_t),
    ]


class JadeMenuIconDesc(C.Structure):
    _fields_ = [
        ("icon_path", C.c_char_p),
        ("icon_data", C.c_void_p),
        ("icon_data_size", C.c_size_t),
        ("icon_codepoint", C.c_uint32),
    ]


class JadeMenuItemDesc(C.Structure):
    _fields_ = [
        ("id", C.c_char_p),
        ("parent_id", C.c_char_p),
        ("label", C.c_char_p),
        ("accelerator", C.c_char_p),
        ("kind", C.c_uint32),
        ("flags", C.c_uint32),
        ("icon", JadeMenuIconDesc),
    ]


class JadeMenuPosition(C.Structure):
    _fields_ = [("x", C.c_int32), ("y", C.c_int32)]


class ObjectState(C.Structure):
    _fields_ = [
        ("kind", U32),
        ("state", U32),
        ("parent_window_id", U32),
        ("default_webview_id", U32),
        ("error_code", I32),
    ]


class WebViewSettings(C.Structure):
    _fields_ = [
        ("struct_size", U32),
        ("abi_version", U32),
        ("autoplay", I32),
        ("background_throttling", I32),
        ("allow_right_click", I32),
        ("user_agent", TXT),
        ("preload_js", TXT),
        ("allow_fullscreen", I32),
        ("postmessage_allowed_origins", TXT),
        ("cors_allowed_origins", TXT),
        ("password_autofill", I32),
        ("form_autofill", I32),
        ("incognito", I32),
        ("disable_clipboard", I32),
        ("proxy_url", TXT),
        ("focused", I32),
        ("profile_name", TXT),
        ("devtools", I32),
        ("zoom_factor", C.c_double),
        ("background_color", TXT),
    ]

    def __init__(self, **values):
        super().__init__()
        self.struct_size = C.sizeof(type(self))
        self.abi_version = ABI_VERSION
        self.allow_right_click = 1
        self.allow_fullscreen = 1
        self.focused = 1
        fields = dict(self._fields_)
        for name, value in values.items():
            if name not in fields:
                raise TypeError(f"Unknown WebViewSettings field: {name}")
            if value is None:
                continue
            setattr(
                self,
                name,
                value.encode("utf-8") if isinstance(value, str) and fields[name] is TXT else value,
            )


class WindowOptions(C.Structure):
    _fields_ = (
        [
            ("struct_size", U32),
            ("abi_version", U32),
            ("title", TXT),
            ("width", I32),
            ("height", I32),
            ("resizable", I32),
            ("noframe", I32),
            ("title_bar_style", TXT),
            ("transparent", I32),
            ("background_color", TXT),
            ("always_on_top", I32),
            ("theme", TXT),
        ]
        + [
            (name, I32)
            for name in (
                "maximized",
                "maximizable",
                "minimizable",
                "x",
                "y",
                "min_width",
                "min_height",
                "max_width",
                "max_height",
                "fullscreen",
                "focus",
                "hide_window",
                "use_page_icon",
                "skip_taskbar",
                "no_activate",
            )
        ]
        + [
            ("background_material", TXT),
            ("titlebar_back", I32),
            ("titlebar_refresh", I32),
            ("titlebar_icon", I32),
        ]
    )

    def __init__(self, **values):
        super().__init__()
        self.struct_size = C.sizeof(type(self))
        self.abi_version = ABI_VERSION
        self.width, self.height = 1240, 820
        self.resizable = self.maximizable = self.minimizable = self.focus = 1
        self.titlebar_back = self.titlebar_refresh = self.titlebar_icon = 1
        self.x = self.y = -1
        fields = dict(self._fields_)
        for name, value in values.items():
            if name not in fields:
                raise TypeError(f"Unknown WindowOptions field: {name}")
            if value is None:
                continue
            setattr(
                self,
                name,
                value.encode("utf-8") if isinstance(value, str) and fields[name] is TXT else value,
            )


class WindowFeatures(C.Structure):
    _fields_ = [
        ("struct_size", U32),
        ("abi_version", U32),
        ("content_protection", I32),
        ("auto_save_state", I32),
        ("splash", C.c_void_p),
        ("corner_radius", U32),
    ]

    def __init__(self, *, content_protection=False, auto_save_state=False, corner_radius=0):
        super().__init__()
        self.struct_size = C.sizeof(type(self))
        self.abi_version = ABI_VERSION
        self.content_protection = int(content_protection)
        self.auto_save_state = int(auto_save_state)
        self.corner_radius = int(corner_radius)


EVENT_CALLBACK = CALLBACK(None, C.POINTER(Event), C.c_void_p)
IPC_CALLBACK = CALLBACK(C.c_void_p, U32, TXT)


class JadeViewError(RuntimeError):
    def __init__(self, code: int, message: str):
        super().__init__(f"JadeView {code}: {message}")
        self.code = code


def encode(value: str) -> bytes:
    return value.encode("utf-8")


class JadeRuntime:
    def __init__(self, dll_path):
        self.lib = (C.WinDLL if os.name == "nt" else C.CDLL)(str(dll_path))
        probe = self.lib.jade_get_abi_info
        probe.argtypes = [C.POINTER(AbiInfo), C.c_size_t]
        probe.restype = I32
        info = AbiInfo()
        if (
            probe(C.byref(info), C.sizeof(info)) != 0
            or (info.abi_version, info.pointer_bits) != (ABI_VERSION, C.sizeof(C.c_void_p) * 8)
            or info.window_options_size < C.sizeof(WindowOptions)
            or info.webview_settings_size < C.sizeof(WebViewSettings)
        ):
            raise RuntimeError(
                f"JadeView DLL ABI mismatch: got abi=0x{info.abi_version:08x}, bits={info.pointer_bits}"
            )

        self.callbacks = []
        signatures = {
            "JadeView_init": ([I32, TXT, TXT, TXT, TXT, I32], I32),
            "jadeview_exit_wait": ([U32], I32),
            "jadeview_version": ([C.c_void_p, C.c_size_t], I32),
            "get_webview_version": ([C.c_void_p, C.c_size_t], I32),
            "jade_last_error_code": ([], I32),
            "jade_last_error_message": ([], C.c_void_p),
            "jade_text_free": ([C.c_void_p], None),
            "jade_text_create": ([TXT], C.c_void_p),
            "on_app_event": ([U32, EVENT_CALLBACK, C.c_void_p], U64),
            "on_window_event": ([U32, U32, EVENT_CALLBACK, C.c_void_p], U64),
            "register_ipc_handler": ([TXT, IPC_CALLBACK], I32),
            "jade_on": ([TXT, IPC_CALLBACK], U32),
            "jade_menu_popup": ([U32, C.POINTER(JadeMenuItemDesc), U32, C.POINTER(JadeMenuPosition)], I32),
            "send_ipc_message": ([U32, TXT, TXT], I32),
            "set_protocol_service_path": ([TXT, C.c_void_p, C.c_size_t, I32], I32),
            "create_webview_window": (
                [TXT, U32, C.POINTER(WindowOptions), C.POINTER(WebViewSettings), C.POINTER(WindowFeatures)],
                U32,
            ),
            "get_default_webview": ([U32], U32),
            "get_window_state": ([U32, C.POINTER(ObjectState)], I32),
            "get_webview_state": ([U32, C.POINTER(ObjectState)], I32),
            "set_titlebar_style": ([U32, I32] + [TXT] * 5, I32),
            "set_titlebar_components": ([U32, I32, I32, I32, I32, I32], I32),
            "set_window_theme": ([U32, TXT], I32),
            "get_window_theme": ([U32], I32),
            "set_window_backdrop": ([U32, TXT], I32),
            "yaml_set": ([TXT, TXT, TXT], I32),
            "yaml_get": ([TXT, TXT, TXT, C.c_size_t], I32),
            "set_window_background_color": ([U32, TXT], I32),
            "set_window_always_on_top": ([U32, I32], I32),
            "set_window_visible": ([U32, I32], I32),
            "set_window_focus": ([U32], I32),
            "set_window_size": ([U32, I32, I32], I32),
            "set_window_position": ([U32, I32, I32], I32),
            "set_window_skip_taskbar": ([U32, I32], I32),
            "set_window_no_activate": ([U32, I32], I32),
            "set_window_level": ([U32, TXT], I32),
            "set_window_ignore_cursor_events": ([U32, I32], I32),
            "get_window_bounds": ([U32, C.c_void_p, I32], I32),
            "minimize_window": ([U32], I32),
            "toggle_maximize_window": ([U32], I32),
            "close_window": ([U32], I32),
            "open_devtools": ([U32], I32),
            "is_windows_11": ([], I32),
            "clipboard_write_text": ([TXT], I32),
            "clipboard_read_text": ([C.c_void_p, C.c_size_t], I32),
            # NTP 网络时间：返回 UTC 毫秒（int64），失败返回 -1。旧 runtime 没有此导出时会自动跳过。
            "jade_ntp_now": ([TXT], C.c_int64),
        }
        for name, (args, res) in signatures.items():
            try:
                fn = getattr(self.lib, name)
            except AttributeError:
                # 某个导出在当前 runtime 里不存在时不要连累整个宿主启动
                continue
            fn.argtypes = args
            fn.restype = res

    def error_text(self) -> str:
        ptr = self.lib.jade_last_error_message()
        try:
            return C.string_at(ptr).decode("utf-8") if ptr else "operation failed"
        finally:
            if ptr:
                self.lib.jade_text_free(ptr)

    def accepted(self, name: str, *args):
        value = getattr(self.lib, name)(*args)
        if value:
            return value
        raise JadeViewError(self.lib.jade_last_error_code(), self.error_text())

    def zero(self, name: str, *args):
        code = getattr(self.lib, name)(*args)
        if code:
            raise JadeViewError(code, self.error_text())
        return code

    def text(self, name: str, *prefix) -> str:
        buf = C.create_string_buffer(65536)
        res = getattr(self.lib, name)(*prefix, buf, len(buf))
        if res <= 0:
            raise JadeViewError(self.lib.jade_last_error_code(), self.error_text())
        return buf.value.decode("utf-8")

    def wait_ready(self, kind: str, identity: int, timeout: float = 30.0):
        deadline = time.monotonic() + timeout
        while True:
            state = ObjectState()
            self.zero("get_" + kind + "_state", identity, C.byref(state))
            if state.state == 4:
                return state
            if state.state >= 5:
                raise JadeViewError(state.error_code, f"{kind} failed to become ready")
            if time.monotonic() >= deadline:
                raise TimeoutError(f"{kind} creation timed out")
            time.sleep(0.01)

    # ---- YAML 持久化（JadeView 自带，文件落在 data_directory 下）---------- #
    def yaml_set_value(self, file_name: str, key_path: str, value: str) -> bool:
        return bool(self.lib.yaml_set(encode(file_name), encode(key_path), encode(value)))

    def yaml_get_value(self, file_name: str, key_path: str) -> str | None:
        """读取字符串值；路径不存在或类型不是字符串时返回 None。"""
        needed = self.lib.yaml_get(encode(file_name), encode(key_path), None, 0)
        if needed <= 0:
            return None
        buffer = C.create_string_buffer(needed)
        if self.lib.yaml_get(encode(file_name), encode(key_path), buffer, needed) != 1:
            return None
        raw = buffer.value.decode("utf-8", "replace")
        try:
            value = json.loads(raw)
        except ValueError:
            return raw
        return value if isinstance(value, str) else None

    def _make_event_receiver(self, callback):
        @EVENT_CALLBACK
        def receive(pointer, _user):
            value = pointer.contents
            body = C.string_at(value.data, value.data_size).decode("utf-8", "replace")
            try:
                payload = json.loads(body)
            except (ValueError, TypeError):
                payload = body
            callback(
                {
                    "name": value.name.decode("utf-8"),
                    "sourceKind": value.source_kind,
                    "sourceId": str(value.source_id),
                    "windowId": value.window_id,
                    "webviewId": value.webview_id,
                    "data": payload,
                }
            )

        self.callbacks.append(receive)
        return receive

    def subscribe_app(self, callback):
        receive = self._make_event_receiver(callback)
        return self.accepted("on_app_event", 0, receive, None)

    def subscribe_window(self, window_id: int, callback):
        receive = self._make_event_receiver(callback)
        return self.accepted("on_window_event", window_id, 0, receive, None)


def build_menu_array(items: list[dict]) -> tuple[object, int, list[bytes]]:
    """把 [{id,label,kind,flags,accelerator}] 编成 JadeMenuItemDesc 数组。

    返回 (数组, 数量, 保活列表)。`c_char_p` 字段只保存指针，不持有 Python 对象，
    所以 encode 出来的 bytes 必须由调用方一直持有到菜单返回，否则指针悬空、
    原生侧读到野字符串（表现为菜单弹不出来或条目为空）。
    """
    keep: list[bytes] = []
    array = (JadeMenuItemDesc * max(1, len(items)))()

    def hold(value: object) -> bytes:
        raw = encode(str(value))
        keep.append(raw)
        return raw

    for index, item in enumerate(items):
        if item.get("id"):
            array[index].id = hold(item["id"])
        # 子项用 parent_id 指向父项 id，父项必须是 kind=1 的 submenu
        if item.get("parent_id"):
            array[index].parent_id = hold(item["parent_id"])
        if item.get("label"):
            array[index].label = hold(item["label"])
        if item.get("accelerator"):
            array[index].accelerator = hold(item["accelerator"])
        array[index].kind = int(item.get("kind", 0))
        array[index].flags = int(item.get("flags", 0))
        # 默认图标字体（SegoeIcons/segmdl2）直接用 codepoint，无需 icon_path
        icon_codepoint = int(item.get("icon_codepoint", 0) or 0)
        if icon_codepoint:
            array[index].icon.icon_codepoint = icon_codepoint
    return array, len(items), keep
