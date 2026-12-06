# JadeDevTools

> 一款面向 Windows 开发者的 macOS 风格桌面工具箱：以 Win32 窗口探测（WinSpy++ / Window Detective）为核心，内置取色、图标、编码、正则、二维码、时间戳等常用工具。

JadeDevTools 由 **JadeView v3 原生运行时 + Python 宿主 + React 前端（WebView2）** 组成。前端负责界面与交互，Python 宿主通过 `ctypes` 直接调用 Win32 / DWM API，负责窗口枚举、属性读取、屏幕拾取、文件读写、NTP 校时等需要原生能力的部分。

---

## 功能一览

| 工具 | 路由 | 说明 |
| --- | --- | --- |
| 窗口探测 | `/window-spy` | 窗口树、属性检查器、拖动 / 点选拾取、窗口操作 |
| 屏幕取色 | `/color-picker` | 系统 EyeDropper 取色，HEX / RGB / HSL 与色阶生成 |
| 图标生成 | `/icon-gen` | 多尺寸 ICO、Linux PNG、MSIX Assets 一键导出 |
| 编码转换 | `/codec` | Base64 / URL / JSON / Hex / 时间戳 / JWT |
| 正则调试 | `/regex` | 实时匹配、分组、替换预览、多语言代码生成 |
| 二维码 | `/qr` | 样式化生成、图片解码、PNG / SVG 导出 |
| 时间戳 | `/timestamp` | 实时时钟、时间戳互转、农历时辰、NTP 校时 |
| 偏好设置 | `/settings` | 主题、背景材质、置顶、运行时信息 |

### 窗口探测（核心）

- **窗口树**：`EnumWindows` + 子窗口递归枚举（最多 16 层），可切换是否包含隐藏窗口，支持按类名 / 标题 / 进程名过滤，输入十进制或 `0x` 句柄回车可直接定位。
- **属性检查**：句柄、类名、标题、控件类型、进程 / 线程、DPI、窗口 / 客户区 / DWM 扩展边框矩形、窗口样式与扩展样式（按位解码为可读名称）、类信息、父子 / 兄弟 / Owner 关系、子窗口列表、光标相对坐标等。
- **两种拾取方式**：
  - 拖动探测：按住左键拖到目标窗口，松开即锁定；
  - 点选：移动鼠标，单击锁定。
  - 拾取期间由独立的全屏透明覆盖窗绘制目标边框、十字指针和 HUD 提示，`Esc` / 右键取消。
- **窗口操作**：高亮闪烁、置前、显示 / 隐藏、最小化 / 最大化 / 还原、启用 / 禁用、置顶、修改标题与矩形、关闭、发送窗口消息、打开进程所在目录。
- **右键菜单**：复制 HWND、类名、标题，刷新窗口树。

### 其他工具

- **屏幕取色**：调用 WebView2 的 EyeDropper API 全屏取色，展示 HEX / RGB / HSL，生成 Ant Design 风格 10 级色阶，保留最近 16 条历史。
- **图标生成**：导入 SVG 或位图，设置圆角、内边距、适应方式、背景；导出 Windows `.ico`（多尺寸）、Linux PNG、Windows + Linux 全套，以及 MSIX `Assets` 图标集，支持渐进式抗锯齿。
- **编码转换**：Base64（UTF-8）、URL 编解码、JSON 格式化 / 压缩、Hex、时间戳、JWT 载荷解析，支持双向转换与一键互换。
- **正则调试**：实时高亮匹配、分组与替换预览，支持常用标志与预设，生成 JavaScript / Python / C# / Go / Rust 代码，工作区自动持久化。
- **二维码**：文本生成二维码，可调模块形状、定位点样式、渐变、纠错级别，支持 PNG / SVG 导出与复制；也支持批量拖入图片用 jsQR 解码。
- **时间戳**：毫秒级实时时钟、时间戳与日期互转（自动识别秒 / 毫秒 / 微秒）、农历与时辰信息、多服务器 NTP 校时。

---

## 技术架构

```
┌──────────────────────────────────────────────┐
│  React 19 + TypeScript + Vite（WebView2）     │
│  页面 / 组件 / 算法库 / 透明覆盖窗页面         │
└───────────────────┬──────────────────────────┘
                    │  window.jade.invoke / on
                    │  IPC 通道 "devtools"（JSON）
┌───────────────────▼──────────────────────────┐
│  Python 宿主（host/）                         │
│  app.py        应用、窗口、菜单、IPC 分发      │
│  jade_sdk.py   JadeView v3 C-API ctypes 绑定  │
│  win32_spy.py  Win32 探测引擎 + 拾取线程       │
│  dev.py        Vite 开发服务器编排             │
└───────────────────┬──────────────────────────┘
                    │  JadeView.dll
        Win32 / DWM / WebView2 / 文件系统
```

- **前端**：React 19、react-router-dom 7、Motion（动画）、lucide-react（图标）、qrcode / jsqr / chinesehours（二维码与农历）。构建产物为 `web/dist`。
- **宿主**：Python 标准库 + `ctypes`，无第三方 Python 依赖；负责所有原生能力与窗口生命周期管理。
- **通信**：前端通过 `window.jade.invoke("devtools", { action, ... })` 发起请求，宿主同步返回 JSON；宿主通过 `send_ipc_message` 向各 WebView 推送事件（主题变更、窗口树、拾取器等）。
- **覆盖窗**：探测时创建一个全屏、透明、无边框、置顶、不抢焦点的独立 WebView 窗口，只渲染边框 / 指针 / HUD，避免干扰目标窗口。
- **拾取线程**：专用线程跑消息循环和 16ms 计时器，轮询 `GetAsyncKeyState` 判断鼠标边沿与 `Esc`，命中测试按 z-order 扫描顶层窗口并递归到最深子窗口。
- **持久化**：界面偏好走 `localStorage`（含 Zustand 风格的轻量 store），背景材质等应用级设置存 JadeView YAML，运行时数据存放在 `.data/`。

### 目录结构

```
JadeDevTools/
├─ run.py                 # 启动入口：解释器位数校验、固定版 WebView2、转调 host.app
├─ host/
│  ├─ app.py              # 应用主体：窗口创建、IPC、覆盖窗、原生菜单、主题材质
│  ├─ jade_sdk.py         # JadeView v3 ABI / 结构体 / 导出函数封装
│  ├─ win32_spy.py        # Win32 窗口枚举、属性检查、命中测试、拾取器、高亮
│  └─ dev.py              # 开发模式下的 Vite 服务器启动与探活
├─ runtime/
│  ├─ JadeView.dll        # 原生运行时（x64）
│  └─ webview2-157/       # 可选：固定版 WebView2 运行时
├─ web/
│  ├─ src/
│  │  ├─ pages/           # 各工具页面
│  │  ├─ components/      # Sidebar / TitleBar / InspectorPanel / WindowTree 等
│  │  ├─ lib/             # bridge、算法、状态、路由、主题过渡
│  │  ├─ overlay/         # 探测覆盖窗页面
│  │  └─ styles/          # 主题变量与组件样式
│  ├─ public/             # 应用图标
│  └─ dist/               # 构建产物（git 忽略）
├─ .data/                 # 运行时数据（git 忽略）
├─ package.json
└─ tsconfig.json
```

---

## 运行环境

- Windows 10 / 11（x64）
- Python 3.10+（推荐 3.12 / 3.13，必须 64 位；`run.py` 会自动切换到匹配位数的解释器）
- Node.js 18+（构建前端）
- Microsoft Edge WebView2 运行时（系统自带或使用 `runtime/webview2-157`）
- `runtime/JadeView.dll`

## 快速开始

```powershell
# 1. 安装前端依赖并构建
npm install
npm run build

# 2. 从源码启动桌面应用
python run.py
```

开发模式（前端热更新，自动启动 Vite）：

```powershell
python run.py --dev
```

启动参数：

| 参数 | 说明 |
| --- | --- |
| `--dev [URL]` | 开发模式；不填 URL 时自动启动本地 Vite（默认 `http://127.0.0.1:5175`），填写时连接已运行的服务器 |
| `--frontend PATH` | 指定前端产物目录，默认 `web/dist` |
| `--dll PATH` | 指定 `JadeView.dll` 路径 |
| `--data PATH` | 指定运行时数据目录，开发模式默认 `.data/dev` |

## 构建与检查

```powershell
npm run check   # tsc --noEmit 类型检查
npm run build   # 类型检查 + vite build → web/dist
```

Python 宿主仅使用标准库，无需额外安装依赖。

---

## 宿主 IPC 能力

`action` 按领域分组：

| 领域 | 动作 |
| --- | --- |
| 应用 | `app.info`、`app.theme`、`app.material`、`app.topmost`、`app.devtools`、`app.windowState`、`app.windowAction` |
| 多窗口 | `app.toolFocus`、`app.toolClose`、`app.navMenu`、`app.selectMenu` |
| 窗口探测 | `spy.tree`、`spy.inspect`、`spy.summary`、`spy.cursor`、`spy.action`、`spy.picker_state`、`spy.start_picker`、`spy.stop_picker` |
| 文件 | `file.readBase64`、`file.writeBase64`、`file.writeBatch` |
| 其他 | `app.clipboard`、`time.ntp` |

宿主 → 前端事件：`theme-changed`、`material-changed`、`nav-open`、`standalone-state`、`select-menu-result`、`spy-hover`、`spy-picked`、`spy-cancelled`、`spy-picker-state`、`spy-overlay`、`spy-cursor`、`ntp-result`。

---

## 设计说明

- **外观**：采用 macOS Sequoia / Sonoma 配色与字体栈（SF Pro / PingFang SC / Segoe UI），统一的设计变量集中在 `web/src/styles/theme.css`。
- **标题栏**：JadeView `BarOverlay` 模式，48dp 自绘标题栏，集成窗口控制、工具条插槽与原生右键菜单。
- **主题**：浅色 / 深色 / 跟随系统；切换时用 View Transitions 做圆形揭示过渡，并同步到所有窗口。
- **背景材质**：Windows 11 下支持 Mica（云母）与 Acrylic（亚克力），页面配合半透明背景透出 DWM 材质。
- **多窗口**：任意工具可通过侧边栏右键菜单「以独立窗口打开」，独立窗口复用同一构建产物。
- **动效**：Motion 弹簧动画 + 对 `prefers-reduced-motion` 的兼容处理，状态反馈保持克制。

## 已知限制

- 仅支持 Windows；系统背景材质需要 Windows 11。
- `JadeView.dll` 与 Python 解释器位数必须一致（仓库内运行时为 x64）。
- 拾取基于全局键鼠状态与透明覆盖窗，极少数全屏独占或带反作弊保护的程序可能无法被探测。
- 目前通过源码运行，仓库未附带打包脚本。
