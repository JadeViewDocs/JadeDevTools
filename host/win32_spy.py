"""Win32 窗口探测引擎：枚举、属性读取、命中测试、拾取器与高亮边框。

三条硬性约束（都是踩过的坑，改之前先读）：

1. **ctypes 回调里不跑业务代码。** 回调只把结果写进字段，由消息循环在回调
   返回之后再处理。跨进程枚举属性（``EnumPropsEx``）这类会被系统线程回调的
   API 一律不用 —— 它会让 CPython 直接崩掉整个进程：
   ``Fatal Python error: _PyThreadState_Attach: non-NULL old thread state``。
2. **所有 user32/kernel32 调用都显式声明 argtypes/restype。** 不声明时 ctypes
   把 Python int 当 32 位 C int，x64 下 HWND 会被截断成随机句柄。
3. **拾取器不用 GetAsyncKeyState 采样判定按下/松开。** 旧实现在快速点击时
   永远等不到「先按下后松开」，导致拖动探测卡死。现在用透明置顶捕获窗 +
   窗口消息驱动：鼠标一动就命中测试，左键松开即锁定。
"""
from __future__ import annotations

import base64
import ctypes as C
from ctypes import wintypes as W
import math
import os
from pathlib import Path
import struct
import subprocess
import threading
import time
from typing import Any, Callable

user32 = C.WinDLL("user32", use_last_error=True)
kernel32 = C.WinDLL("kernel32", use_last_error=True)
gdi32 = C.WinDLL("gdi32", use_last_error=True)
shell32 = C.WinDLL("shell32", use_last_error=True)
dwmapi = C.WinDLL("dwmapi", use_last_error=True)

IS_64BIT = C.sizeof(C.c_void_p) == 8
HWND = W.HWND
LPARAM = C.c_ssize_t
WPARAM = C.c_size_t
LRESULT = C.c_ssize_t
ULONG_PTR = C.c_size_t


# --------------------------------------------------------------------------- #
# 常量
# --------------------------------------------------------------------------- #
GW_HWNDNEXT = 2
GW_HWNDPREV = 3
GW_OWNER = 4
GW_CHILD = 5

GA_ROOT = 2
GA_ROOTOWNER = 3

GWL_STYLE = -16
GWL_EXSTYLE = -20
GWL_ID = -12
GWL_USERDATA = -21

GCL_STYLE = -26
GCL_WNDPROC = -24
GCL_HMODULE = -16
GCL_HICON = -14
GCL_HICONSM = -34
GCL_HCURSOR = -12
GCL_HBRBACKGROUND = -10
GCW_ATOM = -32
GCL_CBWNDEXTRA = -18
GCL_CBCLSEXTRA = -20

WM_GETTEXT = 0x000D
WM_GETTEXTLENGTH = 0x000E
WM_CLOSE = 0x0010
WM_TIMER = 0x0113

WM_APP = 0x8000
WM_HOTKEY = 0x0312

WS_EX_TOPMOST = 0x00000008
WS_EX_TOOLWINDOW = 0x00000080
WS_EX_NOACTIVATE = 0x08000000


SW_HIDE = 0
SW_SHOW = 5
SW_SHOWMAXIMIZED = 3
SW_MINIMIZE = 6
SW_RESTORE = 9

HWND_TOPMOST = -1
HWND_NOTOPMOST = -2
SWP_NOSIZE = 0x0001
SWP_NOMOVE = 0x0002
SWP_NOZORDER = 0x0004
SWP_NOACTIVATE = 0x0010
SWP_SHOWWINDOW = 0x0040
SWP_HIDEWINDOW = 0x0080

SM_XVIRTUALSCREEN = 76
SM_YVIRTUALSCREEN = 77
SM_CXVIRTUALSCREEN = 78
SM_CYVIRTUALSCREEN = 79

SMTO_BLOCK = 0x0001
SMTO_ABORTIFHUNG = 0x0002

DWMWA_EXTENDED_FRAME_BOUNDS = 9
DWMWA_CLOAKED = 14

PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
VK_LBUTTON = 0x01
VK_RBUTTON = 0x02
VK_ESCAPE = 0x1B

# 拾取会话期间注册的全局取消热键：Esc 由系统事件送达，不依赖 16ms 轮询
HOTKEY_CANCEL = 1
MOD_NOREPEAT = 0x4000

TIMER_POLL = 1
POLL_INTERVAL_MS = 16

WM_SPY_START = WM_APP + 1
WM_SPY_STOP = WM_APP + 2
WM_SPY_QUIT = WM_APP + 3
WM_SPY_FLASH = WM_APP + 4

PM_NOREMOVE = 0x0000


class POINT(C.Structure):
    _fields_ = [("x", W.LONG), ("y", W.LONG)]


class RECT(C.Structure):
    _fields_ = [("left", W.LONG), ("top", W.LONG), ("right", W.LONG), ("bottom", W.LONG)]


class MSG(C.Structure):
    _fields_ = [
        ("hwnd", HWND),
        ("message", W.UINT),
        ("wParam", WPARAM),
        ("lParam", LPARAM),
        ("time", W.DWORD),
        ("pt", POINT),
        ("lPrivate", W.DWORD),
    ]


class SHFILEINFOW(C.Structure):
    _fields_ = [
        ("hIcon", W.HICON),
        ("iIcon", C.c_int),
        ("dwAttributes", W.DWORD),
        ("szDisplayName", W.WCHAR * 260),
        ("szTypeName", W.WCHAR * 80),
    ]


class ICONINFO(C.Structure):
    _fields_ = [
        ("fIcon", W.BOOL),
        ("xHotspot", W.DWORD),
        ("yHotspot", W.DWORD),
        ("hbmMask", W.HBITMAP),
        ("hbmColor", W.HBITMAP),
    ]


class BITMAP(C.Structure):
    _fields_ = [
        ("bmType", W.LONG),
        ("bmWidth", W.LONG),
        ("bmHeight", W.LONG),
        ("bmWidthBytes", W.LONG),
        ("bmPlanes", W.WORD),
        ("bmBitsPixel", W.WORD),
        ("bmBits", C.c_void_p),
    ]


class BITMAPINFOHEADER(C.Structure):
    _fields_ = [
        ("biSize", W.DWORD),
        ("biWidth", W.LONG),
        ("biHeight", W.LONG),
        ("biPlanes", W.WORD),
        ("biBitCount", W.WORD),
        ("biCompression", W.DWORD),
        ("biSizeImage", W.DWORD),
        ("biXPelsPerMeter", W.LONG),
        ("biYPelsPerMeter", W.LONG),
        ("biClrUsed", W.DWORD),
        ("biClrImportant", W.DWORD),
    ]


ENUMWINDOWSPROC = C.WINFUNCTYPE(W.BOOL, HWND, LPARAM)


# --------------------------------------------------------------------------- #
# API 声明（显式签名，x64 下不可省略）
# --------------------------------------------------------------------------- #
def _bind(lib, name: str, args: list, restype=C.c_int):
    fn = getattr(lib, name)
    fn.argtypes = args
    fn.restype = restype
    return fn


_get_window = _bind(user32, "GetWindow", [HWND, W.UINT], HWND)
_get_window_rect = _bind(user32, "GetWindowRect", [HWND, C.POINTER(RECT)], W.BOOL)
_get_client_rect = _bind(user32, "GetClientRect", [HWND, C.POINTER(RECT)], W.BOOL)
_is_window = _bind(user32, "IsWindow", [HWND], W.BOOL)
_is_window_visible = _bind(user32, "IsWindowVisible", [HWND], W.BOOL)
_is_window_enabled = _bind(user32, "IsWindowEnabled", [HWND], W.BOOL)
_is_window_unicode = _bind(user32, "IsWindowUnicode", [HWND], W.BOOL)
_is_zoomed = _bind(user32, "IsZoomed", [HWND], W.BOOL)
_is_iconic = _bind(user32, "IsIconic", [HWND], W.BOOL)
_is_hung = _bind(user32, "IsHungAppWindow", [HWND], W.BOOL)
_get_parent = _bind(user32, "GetParent", [HWND], HWND)
_get_ancestor = _bind(user32, "GetAncestor", [HWND, W.UINT], HWND)
_get_window_text_w = _bind(user32, "GetWindowTextW", [HWND, W.LPWSTR, C.c_int], C.c_int)
_get_class_name_w = _bind(user32, "GetClassNameW", [HWND, W.LPWSTR, C.c_int], C.c_int)
_get_window_thread_pid = _bind(user32, "GetWindowThreadProcessId", [HWND, C.POINTER(W.DWORD)], W.DWORD)
_get_cursor_pos = _bind(user32, "GetCursorPos", [C.POINTER(POINT)], W.BOOL)
_screen_to_client = _bind(user32, "ScreenToClient", [HWND, C.POINTER(POINT)], W.BOOL)
_get_async_key_state = _bind(user32, "GetAsyncKeyState", [C.c_int], C.c_short)
_register_hotkey = _bind(user32, "RegisterHotKey", [HWND, C.c_int, W.UINT, W.UINT], W.BOOL)
_unregister_hotkey = _bind(user32, "UnregisterHotKey", [HWND, C.c_int], W.BOOL)
_set_window_pos = _bind(user32, "SetWindowPos", [HWND, HWND, C.c_int, C.c_int, C.c_int, C.c_int, W.UINT], W.BOOL)
_show_window = _bind(user32, "ShowWindow", [HWND, C.c_int], W.BOOL)
_set_window_text_w = _bind(user32, "SetWindowTextW", [HWND, W.LPCWSTR], W.BOOL)
_enable_window = _bind(user32, "EnableWindow", [HWND, W.BOOL], W.BOOL)
_set_foreground_window = _bind(user32, "SetForegroundWindow", [HWND], W.BOOL)
_get_foreground_window = _bind(user32, "GetForegroundWindow", [], HWND)
_post_message_w = _bind(user32, "PostMessageW", [HWND, W.UINT, WPARAM, LPARAM], W.BOOL)
_post_thread_message = _bind(user32, "PostThreadMessageW", [W.DWORD, W.UINT, WPARAM, LPARAM], W.BOOL)
_post_quit_message = _bind(user32, "PostQuitMessage", [C.c_int], None)
_send_message_timeout = _bind(
    user32,
    "SendMessageTimeoutW",
    [HWND, W.UINT, WPARAM, LPARAM, W.UINT, W.UINT, C.POINTER(ULONG_PTR)],
    LRESULT,
)
_get_window_long_ptr = _bind(
    user32, "GetWindowLongPtrW" if IS_64BIT else "GetWindowLongW", [HWND, C.c_int], C.c_ssize_t
)
_get_class_long_ptr = _bind(
    user32, "GetClassLongPtrW" if IS_64BIT else "GetClassLongW", [HWND, C.c_int], C.c_size_t
)
_set_window_long_ptr = _bind(
    user32, "SetWindowLongPtrW" if IS_64BIT else "SetWindowLongW", [HWND, C.c_int, C.c_ssize_t], C.c_ssize_t
)
_set_timer = _bind(user32, "SetTimer", [HWND, C.c_size_t, W.UINT, C.c_void_p], C.c_size_t)
_kill_timer = _bind(user32, "KillTimer", [HWND, C.c_size_t], W.BOOL)
_get_message = _bind(user32, "GetMessageW", [C.POINTER(MSG), HWND, W.UINT, W.UINT], W.BOOL)
_peek_message = _bind(
    user32, "PeekMessageW", [C.POINTER(MSG), HWND, W.UINT, W.UINT, W.UINT], W.BOOL
)
_get_system_metrics = _bind(user32, "GetSystemMetrics", [C.c_int], C.c_int)
_get_desktop_window = _bind(user32, "GetDesktopWindow", [], HWND)
_get_dc = _bind(user32, "GetDC", [HWND], W.HDC)
_release_dc = _bind(user32, "ReleaseDC", [HWND, W.HDC], C.c_int)
_destroy_icon = _bind(user32, "DestroyIcon", [W.HICON], W.BOOL)
_enum_windows = _bind(user32, "EnumWindows", [ENUMWINDOWSPROC, LPARAM], W.BOOL)
_get_dpi_for_window = None
if hasattr(user32, "GetDpiForWindow"):
    _get_dpi_for_window = _bind(user32, "GetDpiForWindow", [HWND], W.UINT)

_get_module_handle = _bind(kernel32, "GetModuleHandleW", [W.LPCWSTR], W.HMODULE)
_get_current_thread_id = _bind(kernel32, "GetCurrentThreadId", [], W.DWORD)
_open_process = _bind(kernel32, "OpenProcess", [W.DWORD, W.BOOL, W.DWORD], W.HANDLE)
_query_full_process_image_name = _bind(
    kernel32, "QueryFullProcessImageNameW", [W.HANDLE, W.DWORD, W.LPWSTR, C.POINTER(W.DWORD)], W.BOOL
)
_close_handle = _bind(kernel32, "CloseHandle", [W.HANDLE], W.BOOL)

_dwm_get_window_attribute = _bind(dwmapi, "DwmGetWindowAttribute", [HWND, W.DWORD, C.c_void_p, W.DWORD], C.c_long)

_get_dibits = _bind(
    gdi32, "GetDIBits", [W.HDC, W.HBITMAP, W.UINT, W.UINT, C.c_void_p, C.c_void_p, W.UINT], C.c_int
)
_get_object_w = _bind(gdi32, "GetObjectW", [W.HANDLE, C.c_int, C.c_void_p], C.c_int)
_delete_object = _bind(gdi32, "DeleteObject", [W.HGDIOBJ], W.BOOL)
_get_icon_info = _bind(user32, "GetIconInfo", [W.HICON, C.POINTER(ICONINFO)], W.BOOL)

_private_extract_icons = _bind(
    shell32,
    "PrivateExtractIconsW",
    [W.LPCWSTR, C.c_int, C.c_int, C.c_int, C.POINTER(W.HICON), C.POINTER(W.UINT), W.UINT, W.UINT],
    W.UINT,
) if hasattr(shell32, "PrivateExtractIconsW") else None
_get_file_info_w = _bind(shell32, "SHGetFileInfoW", [W.LPCWSTR, W.DWORD, C.POINTER(SHFILEINFOW), W.UINT, W.UINT], C.c_size_t)


# --------------------------------------------------------------------------- #
# 小工具
# --------------------------------------------------------------------------- #
def hwnd_to_int(hwnd) -> int:
    if not hwnd:
        return 0
    if isinstance(hwnd, int):
        return hwnd
    return int(C.cast(hwnd, C.c_void_p).value or 0)


def int_to_hwnd(value: int) -> HWND:
    return C.cast(C.c_void_p(int(value) & 0xFFFFFFFFFFFFFFFF), HWND)


def fmt_hwnd(value: int) -> str:
    return f"0x{int(value or 0):08X}"


def get_class_name(hwnd: int) -> str:
    if not hwnd:
        return ""
    buf = C.create_unicode_buffer(512)
    length = _get_class_name_w(int_to_hwnd(hwnd), buf, 512)
    return buf.value[:length] if length > 0 else ""


def get_window_text(hwnd: int) -> str:
    if not hwnd:
        return ""
    buf = C.create_unicode_buffer(1024)
    length = _get_window_text_w(int_to_hwnd(hwnd), buf, 1024)
    return buf.value[:length] if length > 0 else ""


def get_control_text(hwnd: int, timeout_ms: int = 60) -> str:
    """跨进程 WM_GETTEXT：带超时，遇到无响应窗口不会把宿主拖死。"""
    if not hwnd:
        return ""
    hw = int_to_hwnd(hwnd)
    length = _send_message_timeout(hw, WM_GETTEXTLENGTH, 0, 0, SMTO_ABORTIFHUNG | SMTO_BLOCK, timeout_ms, None)
    if length <= 0 or length > 4096:
        return ""
    buf = C.create_unicode_buffer(length + 1)
    address = C.cast(buf, C.c_void_p).value or 0
    result = ULONG_PTR(0)
    ok = _send_message_timeout(
        hw, WM_GETTEXT, length + 1, address, SMTO_ABORTIFHUNG | SMTO_BLOCK, timeout_ms, C.byref(result)
    )
    return buf.value if ok else ""


def rect_dict(rect: RECT) -> dict[str, int]:
    return {
        "left": rect.left,
        "top": rect.top,
        "right": rect.right,
        "bottom": rect.bottom,
        "width": rect.right - rect.left,
        "height": rect.bottom - rect.top,
    }


def window_rect(hwnd: int) -> RECT:
    rect = RECT()
    if hwnd and _get_window_rect(int_to_hwnd(hwnd), C.byref(rect)):
        return rect
    return RECT()


def is_cloaked(hwnd: int) -> bool:
    """DWM cloaked = 被挂起的窗口（UWP 后台、别的虚拟桌面、已关闭但未销毁）。"""
    value = W.DWORD(0)
    try:
        code = _dwm_get_window_attribute(int_to_hwnd(hwnd), DWMWA_CLOAKED, C.byref(value), C.sizeof(value))
    except OSError:
        return False
    return code == 0 and bool(value.value)


def window_pid_tid(hwnd: int) -> tuple[int, int]:
    pid = W.DWORD(0)
    tid = _get_window_thread_pid(int_to_hwnd(hwnd), C.byref(pid)) if hwnd else 0
    return int(pid.value), int(tid)


def virtual_screen() -> tuple[int, int, int, int]:
    """虚拟屏幕（多显示器合起来的桌面）的物理像素矩形。"""
    return (
        _get_system_metrics(SM_XVIRTUALSCREEN),
        _get_system_metrics(SM_YVIRTUALSCREEN),
        max(1, _get_system_metrics(SM_CXVIRTUALSCREEN)),
        max(1, _get_system_metrics(SM_CYVIRTUALSCREEN)),
    )


def ensure_no_activate(hwnd: int) -> None:
    """补上 WS_EX_NOACTIVATE / WS_EX_TOOLWINDOW：不抢焦点、也不进 Alt-Tab。"""
    handle = int_to_hwnd(hwnd)
    style = int(_get_window_long_ptr(handle, GWL_EXSTYLE) or 0)
    _set_window_long_ptr(handle, GWL_EXSTYLE, style | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW)


def find_pid_window_covering(pid: int, left: int, top: int, width: int, height: int) -> int:
    """在指定进程里找「盖住指定矩形」的顶层窗口，返回 HWND。

    JadeView 只暴露 Window ID、不暴露 HWND，而覆盖窗必须加进命中忽略集合。
    这里不假设尺寸单位（物理 or 逻辑），只要求窗口矩形能把整个虚拟屏包住。
    """
    right, bottom = left + width, top + height
    best, best_area = 0, 0

    def collect(hwnd, _lparam):  # noqa: ANN001 - ctypes 回调
        nonlocal best, best_area
        index = hwnd_to_int(hwnd)
        owner_pid, _ = window_pid_tid(index)
        if owner_pid != pid:
            return True
        rect = window_rect(index)
        if rect.left <= left and rect.top <= top and rect.right >= right and rect.bottom >= bottom:
            area = (rect.right - rect.left) * (rect.bottom - rect.top)
            if area > best_area:
                best, best_area = index, area
        return True

    callback = ENUMWINDOWSPROC(collect)
    _enum_windows(callback, 0)
    return best


# --------------------------------------------------------------------------- #
# 样式位解码
# --------------------------------------------------------------------------- #
WINDOW_STYLES: list[tuple[str, int]] = [
    ("WS_POPUP", 0x80000000),
    ("WS_CHILD", 0x40000000),
    ("WS_MINIMIZE", 0x20000000),
    ("WS_VISIBLE", 0x10000000),
    ("WS_DISABLED", 0x08000000),
    ("WS_CLIPSIBLINGS", 0x04000000),
    ("WS_CLIPCHILDREN", 0x02000000),
    ("WS_MAXIMIZE", 0x01000000),
    ("WS_BORDER", 0x00800000),
    ("WS_DLGFRAME", 0x00400000),
    ("WS_VSCROLL", 0x00200000),
    ("WS_HSCROLL", 0x00100000),
    ("WS_SYSMENU", 0x00080000),
    ("WS_THICKFRAME", 0x00040000),
    ("WS_GROUP", 0x00020000),
    ("WS_TABSTOP", 0x00010000),
]

EX_STYLES: list[tuple[str, int]] = [
    ("WS_EX_DLGMODALFRAME", 0x00000001),
    ("WS_EX_NOPARENTNOTIFY", 0x00000004),
    ("WS_EX_TOPMOST", 0x00000008),
    ("WS_EX_ACCEPTFILES", 0x00000010),
    ("WS_EX_TRANSPARENT", 0x00000020),
    ("WS_EX_MDICHILD", 0x00000040),
    ("WS_EX_TOOLWINDOW", 0x00000080),
    ("WS_EX_WINDOWEDGE", 0x00000100),
    ("WS_EX_CLIENTEDGE", 0x00000200),
    ("WS_EX_CONTEXTHELP", 0x00000400),
    ("WS_EX_RIGHT", 0x00001000),
    ("WS_EX_RTLREADING", 0x00002000),
    ("WS_EX_CONTROLPARENT", 0x00010000),
    ("WS_EX_STATICEDGE", 0x00020000),
    ("WS_EX_APPWINDOW", 0x00040000),
    ("WS_EX_LAYERED", 0x00080000),
    ("WS_EX_NOINHERITLAYOUT", 0x00100000),
    ("WS_EX_NOREDIRECTIONBITMAP", 0x00200000),
    ("WS_EX_LAYOUTRTL", 0x00400000),
    ("WS_EX_COMPOSITED", 0x02000000),
    ("WS_EX_NOACTIVATE", 0x08000000),
]

CLASS_STYLES: list[tuple[str, int]] = [
    ("CS_VREDRAW", 0x0001),
    ("CS_HREDRAW", 0x0002),
    ("CS_DBLCLKS", 0x0008),
    ("CS_OWNDC", 0x0020),
    ("CS_CLASSDC", 0x0040),
    ("CS_PARENTDC", 0x0080),
    ("CS_NOCLOSE", 0x0200),
    ("CS_SAVEBITS", 0x0800),
    ("CS_BYTEALIGNCLIENT", 0x1000),
    ("CS_BYTEALIGNWINDOW", 0x2000),
    ("CS_GLOBALCLASS", 0x4000),
    ("CS_DROPSHADOW", 0x00020000),
]

CONTROL_STYLE_MAP: dict[str, list[tuple[str, int]]] = {
    "button": [
        ("BS_PUSHBUTTON", 0x00000000), ("BS_DEFPUSHBUTTON", 0x00000001),
        ("BS_CHECKBOX", 0x00000002), ("BS_AUTOCHECKBOX", 0x00000003),
        ("BS_RADIOBUTTON", 0x00000004), ("BS_3STATE", 0x00000005),
        ("BS_AUTO3STATE", 0x00000006), ("BS_GROUPBOX", 0x00000007),
        ("BS_AUTORADIOBUTTON", 0x00000009), ("BS_OWNERDRAW", 0x0000000B),
        ("BS_ICON", 0x00000040), ("BS_BITMAP", 0x00000080), ("BS_FLAT", 0x00008000),
    ],
    "edit": [
        ("ES_CENTER", 0x0001), ("ES_RIGHT", 0x0002), ("ES_MULTILINE", 0x0004),
        ("ES_UPPERCASE", 0x0008), ("ES_LOWERCASE", 0x0010), ("ES_PASSWORD", 0x0020),
        ("ES_AUTOVSCROLL", 0x0040), ("ES_AUTOHSCROLL", 0x0080),
        ("ES_NOHIDESEL", 0x0100), ("ES_READONLY", 0x0800), ("ES_WANTRETURN", 0x1000),
    ],
    "static": [
        ("SS_CENTER", 0x00000001), ("SS_RIGHT", 0x00000002), ("SS_ICON", 0x00000003),
        ("SS_BITMAP", 0x0000000E), ("SS_OWNERDRAW", 0x0000000D),
        ("SS_NOTIFY", 0x00000100), ("SS_CENTERIMAGE", 0x00000200),
    ],
    "combobox": [
        ("CBS_DROPDOWN", 0x0002), ("CBS_DROPDOWNLIST", 0x0003),
        ("CBS_SORT", 0x0100), ("CBS_HASSTRINGS", 0x0200),
    ],
    "scrollbar": [
        ("SBS_HORZ", 0x0000), ("SBS_VERT", 0x0001),
        ("SBS_TOPALIGN", 0x0002), ("SBS_BOTTOMALIGN", 0x0004),
    ],
    "listbox": [
        ("LBS_NOTIFY", 0x0001), ("LBS_SORT", 0x0002), ("LBS_HASSTRINGS", 0x0040),
        ("LBS_EXTENDEDSEL", 0x0800),
    ],
}


def decode_flags(value: int, table: list[tuple[str, int]]) -> list[dict[str, str]]:
    seen: set[int] = set()
    out: list[dict[str, str]] = []
    for name, mask in table:
        if mask == 0 or mask in seen:
            continue
        if value & mask == mask:
            seen.add(mask)
            out.append({"name": name, "value": f"0x{mask:X}"})
    return out


# 类名前缀 → (kind, 展示名)。来源：WinUser.h / CommCtrl.h 的系统自带窗口类
# + MS「Control Library」控件清单 + UI Automation 的 ClassName→ControlType 对照。
# 顺序敏感：更具体的前缀要排在前面（RichEdit 在 Edit 之前、ComboBoxEx 在 ComboBox 之前）。
CONTROL_KIND_TABLE: tuple[tuple[tuple[str, ...], str, str], ...] = (
    (("richedit", "riched20", "riched", "msftedit"), "richedit", "RichEdit"),
    (("edit",), "edit", "Edit"),
    (("button",), "button", "Button"),
    (("static",), "static", "Static"),
    (("combolbox",), "listbox", "ComboLBox"),
    (("comboboxex",), "comboboxex", "ComboBoxEx"),
    (("combobox",), "combobox", "ComboBox"),
    (("listbox",), "listbox", "ListBox"),
    (("syslistview32",), "listview", "ListView"),
    (("systreeview32",), "treeview", "TreeView"),
    (("systabcontrol32",), "tab", "TabControl"),
    (("sysheader32",), "header", "Header"),
    (("toolbarwindow32",), "toolbar", "Toolbar"),
    (("rebarwindow32",), "rebar", "ReBar"),
    (("msctls_statusbar32",), "statusbar", "StatusBar"),
    (("msctls_progress32",), "progress", "ProgressBar"),
    (("msctls_trackbar32",), "trackbar", "TrackBar"),
    (("msctls_updown32",), "spin", "UpDown"),
    (("msctls_hotkey32",), "hotkey", "HotKey"),
    (("sysanimate32",), "animate", "Animation"),
    (("sysmonthcal32",), "calendar", "MonthCalendar"),
    (("sysdatetimepick32",), "datetime", "DateTimePicker"),
    (("sysipaddress32",), "ipaddress", "IPAddress"),
    (("syspager",), "pager", "Pager"),
    (("syslink",), "link", "SysLink"),
    (("scrollbar",), "scrollbar", "ScrollBar"),
    (("tooltips_class32", "#32774"), "tooltip", "Tooltip"),
    (("#32770",), "dialog", "Dialog"),
    (("#32768",), "menu", "Menu"),
    (("mdiclient", "mdiframe"), "mdi", "MDI Client"),
    (("progman", "workerw", "shell_traywnd", "shelltabwnd", "dv2controlhost"), "desktop", "Shell"),
    (("shelldocdefview", "shelldll_defview", "shelldefview", "cabinetwclass", "explorerwclass"),
     "shell", "Shell View"),
    (("directuihwnd", "ctrlnotifysink"), "directui", "DirectUI"),
    (("afxcontrolbar",), "controlbar", "MFC ControlBar"),
    (("chrome_widgetwin", "chrome_renderwidgethosthwnd", "cefbrowserwindow", "intermediate d3d window"),
     "chromium", "Chromium"),
    (("mozilla",), "gecko", "Gecko"),
    (("hwndwrapper",), "wpf", "WPF"),
    (("windowsforms10",), "winforms", "WinForms"),
    (("applicationframewindow", "windows.ui.", "microsoft.ui.", "xamlexplorer", "inputsite",
      "inputnonclientpointersource", "winuidesktopwin32"), "uwp", "UWP/XAML"),
    (("qt",), "qt", "Qt"),
    (("sunawt",), "java", "Java AWT"),
    (("tktop", "tkchild"), "tk", "Tk"),
    (("gdkwindow",), "gtk", "GTK"),
    (("sdl_app",), "sdl", "SDL"),
)


def lookup_control_kind(class_name: str) -> tuple[str, str]:
    lowered = (class_name or "").lower()
    for prefixes, kind, label in CONTROL_KIND_TABLE:
        if lowered.startswith(prefixes):
            return kind, label
    return "window", "Window"


def control_kind(class_name: str) -> str:
    """类名 → 控件类型标识，供前端选图标。"""
    return lookup_control_kind(class_name)[0]


def infer_control_type(class_name: str, style: int) -> str:
    kind, label = lookup_control_kind(class_name)
    if kind == "button":
        return {
            0: "Button (Push)", 1: "Button (DefPush)", 2: "Button (CheckBox)",
            3: "Button (AutoCheckBox)", 4: "Button (Radio)", 5: "Button (3State)",
            6: "Button (Auto3State)", 7: "Button (GroupBox)", 9: "Button (AutoRadio)",
            0xB: "Button (OwnerDraw)",
        }.get(style & 0x0F, label)
    if kind == "edit":
        return "Edit (Multiline)" if style & 0x0004 else label
    if kind == "combobox":
        return {1: "ComboBox (Simple)", 2: "ComboBox (Dropdown)", 3: "ComboBox (DropList)"}.get(style & 0x3, label)
    return label


def control_style_flags(class_name: str, style: int) -> list[dict[str, str]]:
    lowered = (class_name or "").lower()
    for prefix, table in CONTROL_STYLE_MAP.items():
        if lowered.startswith(prefix):
            return decode_flags(style, [item for item in table if item[1]])
    return []


# --------------------------------------------------------------------------- #
# 进程图标 → BMP data URL
# --------------------------------------------------------------------------- #
def icon_data_url(path: str) -> str | None:
    if not path or not os.path.isfile(path):
        return None
    hicon = W.HICON()
    if _private_extract_icons is not None:
        try:
            if not _private_extract_icons(path, 0, 16, 16, C.byref(hicon), None, 1, 0):
                hicon = W.HICON()
        except OSError:
            hicon = W.HICON()
    if not hicon:
        info_file = SHFILEINFOW()
        _get_file_info_w(path, 0, C.byref(info_file), C.sizeof(info_file), 0x000000100 | 0x000000001)
        hicon = info_file.hIcon
    if not hicon:
        return None

    icon_info = ICONINFO()
    hdc = None
    try:
        if not _get_icon_info(hicon, C.byref(icon_info)):
            return None
        hdc = _get_dc(None)
        if not hdc:
            return None
        bitmap = BITMAP()
        source = icon_info.hbmColor or icon_info.hbmMask
        if not source or not _get_object_w(source, C.sizeof(BITMAP), C.byref(bitmap)):
            return None
        width = bitmap.bmWidth or 16
        height = bitmap.bmHeight or 16
        if not icon_info.hbmColor:
            height = height // 2 or 16
        header = BITMAPINFOHEADER()
        header.biSize = C.sizeof(BITMAPINFOHEADER)
        header.biWidth = width
        header.biHeight = -height  # top-down
        header.biPlanes = 1
        header.biBitCount = 32
        header.biCompression = 0
        header.biSizeImage = width * height * 4
        pixels = (C.c_ubyte * header.biSizeImage)()
        _get_dibits(hdc, source, 0, height, pixels, C.byref(header), 0)
        raw = bytearray(pixels)
        if not icon_info.hbmColor:  # AND 掩码：黑=不透明
            for i in range(0, len(raw), 4):
                raw[i + 3] = 0 if raw[i] else 255
        header_bytes = bytes(C.string_at(C.byref(header), C.sizeof(BITMAPINFOHEADER)))
        file_header = struct.pack("<2sIHHI", b"BM", 14 + len(header_bytes) + len(raw), 0, 0, 14 + len(header_bytes))
        return "data:image/bmp;base64," + base64.b64encode(file_header + header_bytes + bytes(raw)).decode("ascii")
    except OSError:
        return None
    finally:
        if hdc:
            _release_dc(None, hdc)
        for handle in (icon_info.hbmColor, icon_info.hbmMask):
            if handle:
                _delete_object(handle)
        _destroy_icon(hicon)


# --------------------------------------------------------------------------- #
# 拾取器：专用线程跑消息循环 + 鼠标状态轮询，边框/指针交给透明覆盖窗
# --------------------------------------------------------------------------- #
class _PickerHost:
    """拾取会话宿主：一个专用线程只管鼠标状态与命中测试。

    做三件事：
    1. 用 GetAsyncKeyState 的边沿判断按下/松开（不依赖捕获，覆盖窗也不抢焦点）；
    2. 命中测试出目标窗口，并把矩形推给透明覆盖窗（`spy-overlay`）；
    3. 把光标位置推给覆盖窗（`spy-cursor`），由前端 motion 画指针和扩散边框。
    """

    COLOR = 0x00FF7A00
    FLASH_PHASES = 6
    FLASH_PHASE_S = 0.15

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._ready = threading.Event()
        self._thread_id = 0
        self._own_hwnds: set[int] = set()

        self._pending_start: tuple | None = None
        self._notify_on_stop = True
        self._state_active = False

        self._active = False
        self._mode = "click"
        self._include_hidden = False
        self._ignore_pid = 0
        self._on_hover: Callable[[dict], None] | None = None
        self._on_picked: Callable[[int], None] | None = None
        self._on_cancelled: Callable[[str], None] | None = None
        self._target = 0
        self._target_rect: RECT | None = None
        self._last_cursor = (-1, -1)
        self._cursor_sent = (-1, -1)
        self._last_emit = 0.0
        self._pending_event: tuple[str, Any] | None = None
        self._flash_until = 0.0
        self._flash_rect: RECT | None = None
        self._hit_test: Callable[..., int] | None = None
        self._overlay_show: Callable[[bool], None] | None = None
        self._overlay_push: Callable[[dict], None] | None = None
        self._debug = bool(os.environ.get("JADE_SPY_DEBUG"))
        self._button_down = False
        self._drag_armed = False
        self._timer_id = 0
        self._hotkey_active = False

        self._thread = threading.Thread(target=self._run, name="win32-picker", daemon=True)
        self._thread.start()
        self._ready.wait(3.0)

    # ---- 任意线程可调用 -------------------------------------------------- #
    def attach_hit_test(self, fn: Callable[..., int]) -> None:
        self._hit_test = fn

    def attach_overlay(self, show: Callable[[bool], None] | None, push: Callable[[dict], None] | None) -> None:
        """接上透明覆盖窗：边框和闪烁都由它渲染。"""
        with self._lock:
            self._overlay_show = show
            self._overlay_push = push

    def register_ignored(self, hwnd: int) -> None:
        """把外部窗口（比如覆盖窗）加进命中和枚举的忽略集合。"""
        if hwnd:
            self._own_hwnds.add(int(hwnd))

    @property
    def own_hwnds(self) -> set[int]:
        return set(self._own_hwnds)

    @property
    def active(self) -> bool:
        """会话是否在进行中（任意线程可读）。"""
        with self._lock:
            return self._state_active

    def start(self, *, mode, include_hidden, ignore_pid, on_hover, on_picked, on_cancelled) -> None:
        with self._lock:
            self._pending_start = (mode, include_hidden, ignore_pid, on_hover, on_picked, on_cancelled)
            self._state_active = True
        self._post(WM_SPY_START)

    def stop(self, *, notify: bool = True) -> None:
        with self._lock:
            self._notify_on_stop = notify
        self._post(WM_SPY_STOP)

    def flash(self, hwnd: int) -> None:
        self._post(WM_SPY_FLASH, wparam=int(hwnd))

    def close(self) -> None:
        self._post(WM_SPY_QUIT)
        self._thread.join(timeout=1.5)

    def _post(self, message: int, wparam: int = 0, lparam: int = 0) -> None:
        if self._thread_id:
            _post_thread_message(self._thread_id, message, wparam, lparam)

    # ---- 线程主体 -------------------------------------------------------- #
    def _run(self) -> None:
        self._thread_id = int(_get_current_thread_id())
        # 先碰一次消息队列：调用 GetMessage/PeekMessage 之前，别的线程
        # PostThreadMessage 会直接失败。
        peek = MSG()
        _peek_message(C.byref(peek), None, 0, 0, PM_NOREMOVE)
        self._ready.set()

        msg = MSG()
        while True:
            result = _get_message(C.byref(msg), None, 0, 0)
            if result in (0, -1):
                break
            try:
                self._handle(msg)
                self._drain()
            except Exception as exc:  # 单条消息失败不能带走整个拾取线程
                import traceback

                print(f"[SPY] 消息处理异常 {msg.message:#x}: {exc}", flush=True)
                traceback.print_exc()
                try:
                    self._finish("internal_error")
                    self._drain()
                except Exception:
                    pass
        self._teardown()

    def _handle(self, msg: MSG) -> None:
        message = msg.message
        if message == WM_SPY_START:
            self._begin()
        elif message == WM_SPY_STOP:
            self._finish("stopped", notify=self._notify_on_stop)
        elif message == WM_SPY_QUIT:
            _post_quit_message(0)
        elif message == WM_SPY_FLASH:
            self._start_flash(int(msg.wParam))
        elif message == WM_HOTKEY and int(msg.wParam) == HOTKEY_CANCEL:
            self._finish("escape")
        elif message == WM_TIMER and int(msg.wParam) == self._timer_id:
            self._tick()

    @staticmethod
    def _cursor() -> tuple[int, int]:
        point = POINT()
        _get_cursor_pos(C.byref(point))
        return int(point.x), int(point.y)

    def _begin(self) -> None:
        state = self._pending_start
        if state is None:
            return
        mode, include_hidden, ignore_pid, on_hover, on_picked, on_cancelled = state
        if self._active:
            self._finish("replaced", notify=False)

        self._mode = mode
        self._include_hidden = include_hidden
        self._ignore_pid = ignore_pid
        self._on_hover = on_hover
        self._on_picked = on_picked
        self._on_cancelled = on_cancelled
        self._target = 0
        self._target_rect = None
        self._last_cursor = (-1, -1)
        self._cursor_sent = (-1, -1)
        self._last_emit = 0.0
        self._flash_until = 0.0
        self._flash_rect = None

        left = _get_system_metrics(SM_XVIRTUALSCREEN)
        top = _get_system_metrics(SM_YVIRTUALSCREEN)
        width = max(1, _get_system_metrics(SM_CXVIRTUALSCREEN))
        height = max(1, _get_system_metrics(SM_CYVIRTUALSCREEN))
        # 输入与光标都由覆盖窗接管：这里只需要一个计时器跑鼠标状态轮询
        # 线程计时器的 ID 由系统分配（不一定是传入的 1），后面必须用返回值比对/销毁
        self._ensure_timer()
        self._register_escape_hotkey()
        self._active = True
        with self._lock:
            self._state_active = True

        self._button_down = bool(_get_async_key_state(VK_LBUTTON) & 0x8000)
        # 拖动模式的「起始按下」如果已经松开（用户点得太快），退化成点选模式，
        # 等下一次单击再锁定，绝不把按钮底下的窗口当目标。
        self._drag_armed = self._mode == "drag" and self._button_down

        if self._overlay_show:
            self._overlay_show(True)
        self._log(f"begin mode={self._mode} button={self._button_down} armed={self._drag_armed}")

        x, y = self._cursor()
        self._update_hover(x, y, force=True)
        self._push_cursor(x, y)

    def _tick(self) -> None:
        if not self._active:
            self._tick_flash()
            if not self._flash_until:
                self._release_timer()
            return
        if _get_async_key_state(VK_ESCAPE) & 0x8000:
            self._finish("escape")
            return
        # 鼠标状态一律以 GetAsyncKeyState 的边沿为准（不依赖捕获，覆盖窗也不抢焦点）
        if _get_async_key_state(VK_RBUTTON) & 0x8000:
            self._finish("right_click")
            return
        self._on_button(bool(_get_async_key_state(VK_LBUTTON) & 0x8000))
        if not self._active:
            return
        x, y = self._cursor()
        self._update_hover(x, y)
        if (x, y) != self._cursor_sent:
            self._push_cursor(x, y)

    def _on_button(self, down: bool) -> None:
        if not self._active:
            return
        pressed = down and not self._button_down
        released = self._button_down and not down
        self._button_down = down
        if self._drag_armed:
            if released:
                self._log("drag release → 锁定")
                self._commit()
        elif pressed:
            self._log("press → 锁定")
            self._commit()

    def _log(self, message: str) -> None:
        if self._debug:
            print(f"[SPY] {message}", flush=True)

    def _push_cursor(self, x: int, y: int) -> None:
        self._cursor_sent = (x, y)
        if self._overlay_push:
            self._overlay_push({"kind": "cursor", "x": x, "y": y, "mode": self._mode})

    def _hide_cursor(self) -> None:
        self._cursor_sent = (-1, -1)
        if self._overlay_push:
            self._overlay_push({"kind": "cursor", "visible": False})

    # ---- 计时器（拾取与闪烁共用，按需创建/释放） -------------------------- #
    def _ensure_timer(self) -> None:
        if not self._timer_id:
            self._timer_id = int(_set_timer(None, TIMER_POLL, POLL_INTERVAL_MS, None) or 0)

    def _release_timer(self) -> None:
        if self._timer_id:
            _kill_timer(None, self._timer_id)
            self._timer_id = 0

    def _register_escape_hotkey(self) -> None:
        """注册全局 Esc 取消热键；失败则退回计时器轮询。"""
        if self._hotkey_active:
            return
        if _register_hotkey(None, HOTKEY_CANCEL, MOD_NOREPEAT, VK_ESCAPE):
            self._hotkey_active = True
            self._log("esc hotkey registered")
        else:
            self._log(f"esc hotkey unavailable (err={C.get_last_error()})，退回轮询")

    def _unregister_escape_hotkey(self) -> None:
        if self._hotkey_active:
            _unregister_hotkey(None, HOTKEY_CANCEL)
            self._hotkey_active = False

    # ---- 高亮闪烁：只推一次，动画在前端跑 -------------------------------- #
    def _start_flash(self, hwnd: int) -> None:
        if self._active or not hwnd or not _is_window(int_to_hwnd(hwnd)):
            return
        self._flash_rect = window_rect(hwnd)
        self._flash_until = time.monotonic() + self.FLASH_PHASES * self.FLASH_PHASE_S + 0.06
        if self._overlay_show:
            self._overlay_show(True)
        if self._overlay_push:
            rect = self._flash_rect
            self._overlay_push(
                {
                    "visible": True,
                    "mode": "flash",
                    "rect": [rect.left, rect.top, rect.right, rect.bottom],
                    "flashMs": int(self.FLASH_PHASES * self.FLASH_PHASE_S * 1000),
                }
            )
        self._ensure_timer()
        self._log(f"flash {fmt_hwnd(hwnd)} rect={self._flash_rect.left},{self._flash_rect.top}")

    def _tick_flash(self) -> None:
        if not self._flash_until:
            return
        if self._active:
            # 拾取会话接管了覆盖窗，别让闪烁的收尾把边框关掉
            self._flash_until = 0.0
            return
        if time.monotonic() < self._flash_until:
            return
        self._flash_until = 0.0
        self._flash_rect = None
        if self._overlay_push:
            self._overlay_push({"visible": False})
        if self._overlay_show:
            self._overlay_show(False)

    # ---- 命中与事件 ------------------------------------------------------ #
    def _update_hover(self, x: int, y: int, *, force: bool = False) -> None:
        if not self._hit_test:
            return
        moved = abs(x - self._last_cursor[0]) + abs(y - self._last_cursor[1])
        if not force and moved < 2:
            return
        self._last_cursor = (x, y)
        target = self._hit_test(
            x, y, include_hidden=self._include_hidden, ignore_pid=self._ignore_pid, ignore=self._own_hwnds
        )
        if target == self._target and not force:
            now = time.monotonic()
            if now - self._last_emit < 0.1:
                return
        self._target = target
        if not target:
            self._target_rect = None
            if self._overlay_push:
                self._overlay_push({"visible": False})
            return
        self._last_emit = time.monotonic()
        rect = window_rect(target)
        self._target_rect = rect
        if self._overlay_push:
            self._overlay_push(
                {"visible": True, "mode": "pick", "rect": [rect.left, rect.top, rect.right, rect.bottom]}
            )
        self._pending_event = ("hover", (target, x, y, rect))

    def _commit(self) -> None:
        target = self._target
        if not target:
            x, y = self._cursor()
            self._update_hover(x, y, force=True)
            target = self._target
        if target:
            self._pending_event = ("picked", target)
            self._finish(None, notify=False)
        else:
            self._finish("no_target")

    def _finish(self, reason: str | None, *, notify: bool = True) -> None:
        was_active = self._active
        self._log(f"finish reason={reason} notify={notify} was_active={was_active} target={fmt_hwnd(self._target)}")
        self._active = False
        with self._lock:
            self._state_active = False

        if not self._flash_until:
            self._release_timer()
        self._unregister_escape_hotkey()
        self._hide_cursor()
        if self._overlay_push:
            try:
                self._overlay_push({"visible": False})
            except Exception:
                pass
        if self._overlay_show:
            try:
                self._overlay_show(False)
            except Exception:
                pass
        if was_active and notify and reason:
            self._pending_event = ("cancelled", reason)

    def _drain(self) -> None:
        event, self._pending_event = self._pending_event, None
        if event is None:
            return
        kind, payload = event
        if kind == "hover" and self._on_hover:
            hwnd, x, y, rect = payload
            self._on_hover({"hwnd": hwnd, "cursor": {"x": x, "y": y}, "rect": rect_dict(rect)})
        elif kind == "picked" and self._on_picked:
            self._on_picked(int(payload))
        elif kind == "cancelled" and self._on_cancelled:
            self._on_cancelled(str(payload))

    def _teardown(self) -> None:
        self._active = False
        with self._lock:
            self._state_active = False
        self._flash_until = 0.0
        self._flash_rect = None
        self._release_timer()
        self._unregister_escape_hotkey()
        self._hide_cursor()
        if self._overlay_push:
            try:
                self._overlay_push({"visible": False})
            except Exception:
                pass
        if self._overlay_show:
            try:
                self._overlay_show(False)
            except Exception:
                pass



# --------------------------------------------------------------------------- #
# 引擎
# --------------------------------------------------------------------------- #
class Win32SpyEngine:
    def __init__(self) -> None:
        self._pid_cache: dict[int, tuple[str, str]] = {}
        self._icon_cache: dict[str, str | None] = {}
        self._icon_lock = threading.Lock()
        self._own_pid = os.getpid()
        self._local = threading.local()

        def collect(hwnd, _lparam):  # noqa: ANN001 - ctypes 回调
            buffer = getattr(self._local, "buffer", None)
            if buffer is not None:
                buffer.append(hwnd_to_int(hwnd))
            return True

        self._enum_callback = ENUMWINDOWSPROC(collect)
        self.picker = _PickerHost()
        self.picker.attach_hit_test(self.hit_test)

    # ---- 进程 ------------------------------------------------------------ #
    def process_info(self, pid: int) -> tuple[str, str]:
        cached = self._pid_cache.get(pid)
        if cached:
            return cached
        path = ""
        handle = _open_process(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
        if handle:
            try:
                size = W.DWORD(32768)
                buf = C.create_unicode_buffer(size.value)
                if _query_full_process_image_name(handle, 0, buf, C.byref(size)):
                    path = buf.value
            finally:
                _close_handle(handle)
        result = (os.path.basename(path) if path else "", path)
        if pid:
            self._pid_cache[pid] = result
        return result

    def icon_for_path(self, path: str) -> str | None:
        if not path:
            return None
        with self._icon_lock:
            if path in self._icon_cache:
                return self._icon_cache[path]
        data = icon_data_url(path)
        with self._icon_lock:
            self._icon_cache[path] = data
        return data

    def summary(self, hwnd: int) -> dict[str, Any]:
        pid, tid = window_pid_tid(hwnd)
        name, _ = self.process_info(pid)
        return {
            "hwnd": hwnd,
            "hwndHex": fmt_hwnd(hwnd),
            "className": get_class_name(hwnd),
            "title": get_window_text(hwnd),
            "pid": pid,
            "tid": tid,
            "processName": name,
            "rect": rect_dict(window_rect(hwnd)),
        }

    # ---- 枚举 ------------------------------------------------------------ #
    def top_level_windows(self) -> list[int]:
        self._local.buffer = []
        _enum_windows(self._enum_callback, 0)
        buffer = self._local.buffer
        self._local.buffer = []
        return buffer

    def _children(self, hwnd: int) -> list[int]:
        out: list[int] = []
        child = _get_window(int_to_hwnd(hwnd), GW_CHILD)
        while child:
            index = hwnd_to_int(child)
            if index:
                out.append(index)
            child = _get_window(child, GW_HWNDNEXT)
        return out

    def get_window_tree(self, *, include_hidden: bool = True, max_depth: int = 16) -> dict[str, Any]:
        icons: dict[str, str] = {}
        own_hwnds = self.picker.own_hwnds
        total = 0

        def build(hwnd: int, depth: int, seen: set[int]) -> dict[str, Any] | None:
            nonlocal total
            if hwnd in seen or depth > max_depth:
                return None
            seen.add(hwnd)
            visible = bool(_is_window_visible(int_to_hwnd(hwnd)))
            if not visible and not include_hidden:
                return None
            pid, tid = window_pid_tid(hwnd)
            name, path = self.process_info(pid)
            class_name = get_class_name(hwnd)
            node: dict[str, Any] = {
                "hwnd": hwnd,
                "hwndHex": fmt_hwnd(hwnd),
                "className": class_name,
                "kind": control_kind(class_name),
                "title": get_window_text(hwnd),
                "visible": visible,
                "enabled": bool(_is_window_enabled(int_to_hwnd(hwnd))),
                "pid": pid,
                "tid": tid,
                "processName": name,
                "cloaked": (not visible) and is_cloaked(hwnd),
                "isSelf": pid == self._own_pid,
                "iconKey": path if depth <= 1 else "",
                "children": [],
            }
            if depth <= 1 and path and path not in icons and len(icons) < 80:
                data = self.icon_for_path(path)
                if data:
                    icons[path] = data
            total += 1
            if depth < max_depth:
                for child in self._children(hwnd):
                    if child in own_hwnds:
                        continue
                    built = build(child, depth + 1, seen)
                    if built is not None:
                        node["children"].append(built)
            return node

        windows: list[dict[str, Any]] = []
        seen: set[int] = set()
        for top in self.top_level_windows():
            if top in own_hwnds:
                continue
            built = build(top, 1, seen)
            if built is not None:
                windows.append(built)
        return {
            "windows": windows,
            "topLevelCount": len(windows),
            "totalCount": total,
            "icons": icons,
            "selfPid": self._own_pid,
        }

    # ---- 命中测试 -------------------------------------------------------- #
    def hit_test(
        self,
        x: int,
        y: int,
        *,
        include_hidden: bool = False,
        ignore_pid: int = 0,
        ignore: set[int] | None = None,
    ) -> int:
        """返回该屏幕坐标下最深的窗口（z-order 自上而下）。

        用 z-order 扫描而不是 ``WindowFromPoint``：探测时透明捕获窗盖在全屏，
        ``WindowFromPoint`` 只会拿到捕获窗自己。
        """
        containers: list[int] = []
        for top in self.top_level_windows():
            if ignore and top in ignore:
                continue
            visible = bool(_is_window_visible(int_to_hwnd(top)))
            if not visible and not include_hidden:
                continue
            if is_cloaked(top):
                continue
            if ignore_pid and window_pid_tid(top)[0] == ignore_pid:
                continue
            rect = RECT()
            if not _get_window_rect(int_to_hwnd(top), C.byref(rect)):
                continue
            if rect.left <= x < rect.right and rect.top <= y < rect.bottom:
                containers.append(top)

        point = POINT(int(x), int(y))
        for container in containers:
            found = self._deepest_child(container, point, include_hidden, ignore, 0)
            if found:
                return found
        return 0

    def _deepest_child(
        self, parent: int, point: POINT, include_hidden: bool, ignore: set[int] | None, depth: int
    ) -> int:
        if depth > 24:
            return parent
        best = 0
        best_area: int | None = None
        child = _get_window(int_to_hwnd(parent), GW_CHILD)
        while child:
            index = hwnd_to_int(child)
            if index and not (ignore and index in ignore):
                if include_hidden or _is_window_visible(child):
                    rect = RECT()
                    if _get_window_rect(child, C.byref(rect)):
                        if rect.left <= point.x < rect.right and rect.top <= point.y < rect.bottom:
                            area = max(1, (rect.right - rect.left) * (rect.bottom - rect.top))
                            if best_area is None or area <= best_area:
                                best = index
                                best_area = area
            child = _get_window(child, GW_HWNDNEXT)
        if not best:
            return parent
        return self._deepest_child(best, point, include_hidden, ignore, depth + 1)

    def window_at(self, x: int, y: int) -> int:
        return self.hit_test(x, y, include_hidden=False, ignore_pid=0, ignore=self.picker.own_hwnds)

    @staticmethod
    def cursor_position() -> tuple[int, int]:
        point = POINT()
        _get_cursor_pos(C.byref(point))
        return int(point.x), int(point.y)

    # ---- 详情 ------------------------------------------------------------ #
    def _ref(self, hwnd: int) -> dict[str, Any] | None:
        if not hwnd or not _is_window(int_to_hwnd(hwnd)):
            return None
        return {
            "hwnd": hwnd,
            "hwndHex": fmt_hwnd(hwnd),
            "className": get_class_name(hwnd),
            "title": get_window_text(hwnd),
            "visible": bool(_is_window_visible(int_to_hwnd(hwnd))),
            "rect": rect_dict(window_rect(hwnd)),
        }

    def inspect_window(self, hwnd: int) -> dict[str, Any]:
        hw = int_to_hwnd(hwnd)
        if not hwnd or not _is_window(hw):
            raise ValueError(f"窗口句柄无效或已销毁: {fmt_hwnd(hwnd)}")

        pid, tid = window_pid_tid(hwnd)
        name, path = self.process_info(pid)
        class_name = get_class_name(hwnd)
        style = int(_get_window_long_ptr(hw, GWL_STYLE) or 0) & 0xFFFFFFFF
        ex_style = int(_get_window_long_ptr(hw, GWL_EXSTYLE) or 0) & 0xFFFFFFFF
        class_style = int(_get_class_long_ptr(hw, GCL_STYLE) or 0) & 0xFFFFFFFF
        control_id = int(_get_window_long_ptr(hw, GWL_ID) or 0)

        rect = window_rect(hwnd)
        client = RECT()
        _get_client_rect(hw, C.byref(client))

        origin = POINT(0, 0)
        _screen_to_client(hw, C.byref(origin))

        frame = RECT()
        extended = None
        try:
            if _dwm_get_window_attribute(hw, DWMWA_EXTENDED_FRAME_BOUNDS, C.byref(frame), C.sizeof(frame)) == 0:
                extended = rect_dict(frame)
        except OSError:
            extended = None

        cursor = POINT()
        _get_cursor_pos(C.byref(cursor))
        relative = POINT(cursor.x, cursor.y)
        _screen_to_client(hw, C.byref(relative))

        parent = hwnd_to_int(_get_parent(hw))
        root = hwnd_to_int(_get_ancestor(hw, GA_ROOT))
        root_owner = hwnd_to_int(_get_ancestor(hw, GA_ROOTOWNER))
        owner = hwnd_to_int(_get_window(hw, GW_OWNER))
        prev_sibling = hwnd_to_int(_get_window(hw, GW_HWNDPREV))
        next_sibling = hwnd_to_int(_get_window(hw, GW_HWNDNEXT))
        first_child = hwnd_to_int(_get_window(hw, GW_CHILD))

        dpi = 96
        if _get_dpi_for_window is not None:
            try:
                dpi = int(_get_dpi_for_window(hw)) or 96
            except OSError:
                dpi = 96

        children = [item for item in (self._ref(child) for child in self._children(hwnd)[:200]) if item]

        return {
            "hwnd": hwnd,
            "hwndHex": fmt_hwnd(hwnd),
            "title": get_window_text(hwnd),
            "controlText": get_control_text(hwnd),
            "className": class_name,
            "realClassName": class_name,
            "controlType": infer_control_type(class_name, style),
            "controlId": control_id,
            "controlIdHex": f"0x{control_id & 0xFFFFFFFF:08X}",
            "parentHwnd": parent,
            "parentHwndHex": fmt_hwnd(parent),
            "rootHwnd": root,
            "rootHwndHex": fmt_hwnd(root),
            "rootOwnerHwnd": root_owner,
            "rootOwnerHwndHex": fmt_hwnd(root_owner),
            "ownerHwnd": owner,
            "ownerHwndHex": fmt_hwnd(owner),
            "windowRect": rect_dict(rect),
            "clientRect": rect_dict(client),
            "relativeRect": {"left": origin.x, "top": origin.y, "right": 0, "bottom": 0, "width": 0, "height": 0},
            "extendedFrameRect": extended,
            "tid": tid,
            "pid": pid,
            "processName": name,
            "processPath": path,
            "icon": self.icon_for_path(path),
            "cursorScreen": {"x": int(cursor.x), "y": int(cursor.y)},
            "cursorRelative": {"x": int(relative.x), "y": int(relative.y)},
            "dpi": dpi,
            "isUnicode": bool(_is_window_unicode(hw)),
            "isVisible": bool(_is_window_visible(hw)),
            "isEnabled": bool(_is_window_enabled(hw)),
            "isZoomed": bool(_is_zoomed(hw)),
            "isIconic": bool(_is_iconic(hw)),
            "isHung": bool(_is_hung(hw)),
            "isTopmost": bool(ex_style & WS_EX_TOPMOST),
            "cloaked": is_cloaked(hwnd),
            "wndProc": f"0x{int(_get_class_long_ptr(hw, GCL_WNDPROC) or 0):X}",
            "hInstance": f"0x{int(_get_class_long_ptr(hw, GCL_HMODULE) or 0):X}",
            "userData": f"0x{int(_get_window_long_ptr(hw, GWL_USERDATA) or 0):X}",
            "style": style,
            "styleHex": f"0x{style:08X}",
            "exStyle": ex_style,
            "exStyleHex": f"0x{ex_style:08X}",
            "styleFlags": decode_flags(style, WINDOW_STYLES),
            "controlStyleFlags": control_style_flags(class_name, style),
            "exStyleFlags": decode_flags(ex_style, EX_STYLES),
            "classInfo": {
                "className": class_name,
                "realClassName": class_name,
                "atom": f"0x{int(_get_class_long_ptr(hw, GCW_ATOM) or 0):04X}",
                "style": class_style,
                "styleHex": f"0x{class_style:08X}",
                "styleFlags": decode_flags(class_style, CLASS_STYLES),
                "cbClsExtra": int(_get_class_long_ptr(hw, GCL_CBCLSEXTRA) or 0),
                "cbWndExtra": int(_get_class_long_ptr(hw, GCL_CBWNDEXTRA) or 0),
                "hInstance": f"0x{int(_get_class_long_ptr(hw, GCL_HMODULE) or 0):X}",
                "hIcon": f"0x{int(_get_class_long_ptr(hw, GCL_HICON) or 0):X}",
                "hIconSm": f"0x{int(_get_class_long_ptr(hw, GCL_HICONSM) or 0):X}",
                "hCursor": f"0x{int(_get_class_long_ptr(hw, GCL_HCURSOR) or 0):X}",
                "hbrBackground": f"0x{int(_get_class_long_ptr(hw, GCL_HBRBACKGROUND) or 0):X}",
            },
            "relations": {
                "parent": self._ref(parent),
                "owner": self._ref(owner),
                "root": self._ref(root),
                "firstChild": self._ref(first_child),
                "prevSibling": self._ref(prev_sibling),
                "nextSibling": self._ref(next_sibling),
                "children": children,
            },
        }

    # ---- 拾取器 ---------------------------------------------------------- #
    def start_picker(
        self,
        *,
        mode: str,
        include_hidden: bool = False,
        ignore_self: bool = True,
        on_hover: Callable[[dict], None],
        on_picked: Callable[[int], None],
        on_cancelled: Callable[[str], None],
    ) -> None:
        self.picker.start(
            mode="drag" if mode == "drag" else "click",
            include_hidden=include_hidden,
            ignore_pid=self._own_pid if ignore_self else 0,
            on_hover=on_hover,
            on_picked=on_picked,
            on_cancelled=on_cancelled,
        )

    def stop_picker(self, *, notify: bool = True) -> None:
        self.picker.stop(notify=notify)

    def flash(self, hwnd: int) -> None:
        self.picker.flash(hwnd)

    def close(self) -> None:
        self.picker.close()

    # ---- 动作 ------------------------------------------------------------ #
    def perform_action(self, hwnd: int, action: str, params: dict[str, Any]) -> Any:
        hw = int_to_hwnd(hwnd)
        if not hwnd or not _is_window(hw):
            raise ValueError(f"窗口句柄无效或已销毁: {fmt_hwnd(hwnd)}")

        if action == "highlight":
            # 高亮闪烁的目的是让用户看到窗口在哪；若窗口在后台被遮挡，
            # 边框闪了也看不见。先检测它是否在前台，不在就置前再闪。
            root = int_to_hwnd(_get_ancestor(hw, GA_ROOTOWNER) or hw)
            foreground = int_to_hwnd(_get_foreground_window())
            root_int = hwnd_to_int(root)
            was_foreground = bool(root_int) and root_int == hwnd_to_int(foreground)
            brought = False
            if not was_foreground:
                # 最小化的窗口必须先还原，否则 SetForegroundWindow 无效、边框也画不出来
                if _is_iconic(root):
                    _show_window(root, SW_RESTORE)
                brought = bool(_set_foreground_window(root))
            self.flash(hwnd)
            return {"foreground": was_foreground, "broughtToFront": brought}
        if action == "set_title":
            return bool(_set_window_text_w(hw, str(params.get("title", ""))))
        if action == "show":
            return bool(_show_window(hw, SW_SHOW))
        if action == "hide":
            return bool(_show_window(hw, SW_HIDE))
        if action == "minimize":
            return bool(_show_window(hw, SW_MINIMIZE))
        if action == "maximize":
            return bool(_show_window(hw, SW_SHOWMAXIMIZED))
        if action == "restore":
            return bool(_show_window(hw, SW_RESTORE))
        if action == "enable":
            return bool(_enable_window(hw, bool(params.get("enabled", True))))
        if action == "topmost":
            topmost = bool(params.get("topmost", True))
            insert_after = int_to_hwnd(HWND_TOPMOST if topmost else HWND_NOTOPMOST)
            return bool(_set_window_pos(hw, insert_after, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE))
        if action == "bring_to_front":
            return bool(_set_foreground_window(hw))
        if action == "set_rect":
            x, y = int(params["x"]), int(params["y"])
            width, height = max(1, int(params["width"])), max(1, int(params["height"]))
            return bool(_set_window_pos(hw, None, x, y, width, height, SWP_NOZORDER | SWP_NOACTIVATE))
        if action == "close":
            return bool(_post_message_w(hw, WM_CLOSE, 0, 0))
        if action == "send_message":
            message_id = int(str(params["message"]), 0)
            wparam = int(str(params.get("wParam", "0")), 0)
            lparam = int(str(params.get("lParam", "0")), 0)
            if bool(params.get("post", False)):
                return {"posted": bool(_post_message_w(hw, message_id, wparam, lparam)), "result": 0}
            result = ULONG_PTR(0)
            ok = bool(
                _send_message_timeout(
                    hw, message_id, wparam, lparam, SMTO_ABORTIFHUNG | SMTO_BLOCK, 1500, C.byref(result)
                )
            )
            return {"sent": ok, "result": int(result.value), "resultHex": f"0x{int(result.value):X}"}
        if action == "open_process_dir":
            pid, _ = window_pid_tid(hwnd)
            _, path = self.process_info(pid)
            if not path or not os.path.exists(path):
                raise ValueError("未找到进程可执行文件路径")
            subprocess.Popen(["explorer.exe", f"/select,{path}"])
            return True
        raise ValueError(f"未知窗口操作: {action}")
