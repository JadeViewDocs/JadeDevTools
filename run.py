"""JadeDevTools 启动入口。

JadeView.dll 是原生库，**必须**与 Python 解释器位数一致（runtime 目录里是 x64）。
这条脚本会在启动前校验位数：如果你用的是 32 位 python（例如 Python312-32），
它会自动找到一个 64 位解释器并用它重新执行自己，避免 `WinError 193`。
"""
from __future__ import annotations

import glob
import os
from pathlib import Path
import re
import struct
import subprocess
import sys

ROOT = Path(__file__).resolve().parent
DLL_PATH = ROOT / "runtime" / "JadeView.dll"
CACHE_PATH = ROOT / ".data" / "runtime-python.txt"
# WebView2 158 的 EyeDropper 回归期间，可放一份固定版 157 运行时到这里临时降级；
# 目录不存在时继续使用系统 Evergreen 运行时。
WEBVIEW2_FIXED = ROOT / "runtime" / "webview2-157"
REEXEC_ENV = "JADE_DEVTOOLS_REEXEC"

MACHINE_BITS = {0x014C: 32, 0x8664: 64, 0xAA64: 64}


def dll_bits(path: Path = DLL_PATH) -> int | None:
    """读取 PE 头，返回 JadeView.dll 需要的解释器位数。"""
    try:
        with path.open("rb") as handle:
            head = handle.read(0x40)
            if len(head) < 0x40 or head[:2] != b"MZ":
                return None
            offset = struct.unpack_from("<I", head, 0x3C)[0]
            handle.seek(offset + 4)
            machine = struct.unpack("<H", handle.read(2))[0]
    except OSError:
        return None
    return MACHINE_BITS.get(machine)


def python_bits(executable: str | Path) -> int | None:
    """探测某个解释器的位数（启动一次子进程，~40ms）。"""
    try:
        result = subprocess.run(
            [str(executable), "-c", "import struct;print(struct.calcsize('P')*8)"],
            capture_output=True,
            text=True,
            timeout=20,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if result.returncode != 0:
        return None
    try:
        return int(result.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError):
        return None


def _version_of(executable: str | Path) -> tuple[int, int]:
    try:
        result = subprocess.run(
            [str(executable), "-c", "import sys;print('%d.%d' % sys.version_info[:2])"],
            capture_output=True,
            text=True,
            timeout=20,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        major, minor = result.stdout.strip().splitlines()[-1].split(".")
        return int(major), int(minor)
    except (OSError, subprocess.SubprocessError, ValueError, IndexError):
        return (0, 0)


def candidate_interpreters() -> list[Path]:
    found: list[Path] = []

    def add(path: str | Path | None) -> None:
        if not path:
            return
        candidate = Path(path)
        try:
            resolved = candidate.resolve()
        except OSError:
            return
        if resolved.is_file() and resolved not in found:
            found.append(resolved)

    if CACHE_PATH.is_file():
        try:
            add(CACHE_PATH.read_text(encoding="utf-8").strip())
        except OSError:
            pass

    add(sys.executable)

    # py launcher 注册过的版本
    try:
        listing = subprocess.run(
            ["py", "-0p"],
            capture_output=True,
            text=True,
            timeout=20,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        for line in listing.stdout.splitlines():
            match = re.search(r"([A-Za-z]:\\.*?\.exe)", line)
            if match:
                add(match.group(1))
    except (OSError, subprocess.SubprocessError):
        pass

    patterns = []
    local_appdata = os.environ.get("LOCALAPPDATA")
    appdata = os.environ.get("APPDATA")
    if local_appdata:
        patterns.append(f"{local_appdata}\\Programs\\Python\\Python3*\\python.exe")
    if appdata:
        patterns.append(f"{appdata}\\uv\\python\\cpython-3*-windows-x86_64-none\\python.exe")
    patterns.append("C:\\Python3*\\python.exe")
    for pattern in patterns:
        for match in sorted(glob.glob(pattern)):
            add(match)
    return found


def pick_interpreter(required: int) -> Path | None:
    scored: list[tuple[tuple[int, int], Path]] = []
    for candidate in candidate_interpreters():
        if python_bits(candidate) != required:
            continue
        version = _version_of(candidate)
        if version < (3, 10):
            continue
        scored.append((version, candidate))
    if not scored:
        return None
    # 优先新版本，但 3.12 / 3.13 明显是这里验证过的组合，排在前面
    scored.sort(key=lambda item: (item[0] in ((3, 12), (3, 13)), item[0]), reverse=True)
    return scored[0][1]


def remember(path: Path) -> None:
    try:
        CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
        CACHE_PATH.write_text(str(path), encoding="utf-8")
    except OSError:
        pass


def main() -> int:
    required = dll_bits()
    current = struct.calcsize("P") * 8
    if required and required != current:
        if os.environ.get(REEXEC_ENV) == "1":
            print(
                f"[run] 已切换到 64 位解释器但仍不匹配：需要 {required} 位，当前 {current} 位。\n"
                f"[run] 请手动使用 {required} 位 Python 运行，或替换 runtime/JadeView.dll。",
                file=sys.stderr,
            )
            return 2
        replacement = pick_interpreter(required)
        if replacement is None:
            print(
                f"[run] runtime/JadeView.dll 需要 {required} 位 Python，当前解释器是 {current} 位，"
                f"且没有找到可用的 {required} 位解释器。\n"
                f"[run] 安装一个 {required} 位 Python（或 uv python install）后重试。",
                file=sys.stderr,
            )
            return 2
        print(
            f"[run] 当前解释器为 {current} 位，JadeView.dll 需要 {required} 位 → 切换到 {replacement}",
            file=sys.stderr,
            flush=True,
        )
        remember(replacement)
        env = dict(os.environ, **{REEXEC_ENV: "1"})
        try:
            return subprocess.call([str(replacement), *sys.argv], cwd=str(ROOT), env=env)
        except KeyboardInterrupt:
            return 130

    # 固定版运行时随应用走：只影响本进程，删掉目录即可回到系统 Evergreen。
    if (WEBVIEW2_FIXED / "msedgewebview2.exe").is_file():
        os.environ["WEBVIEW2_BROWSER_EXECUTABLE_FOLDER"] = str(WEBVIEW2_FIXED)
        print(f"[run] 使用固定版 WebView2：{WEBVIEW2_FIXED}", flush=True)

    from host.app import main as app_main

    return app_main()


if __name__ == "__main__":
    raise SystemExit(main())
