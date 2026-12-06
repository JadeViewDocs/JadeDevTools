import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import App from "./App";
import { installContextMenuFilter } from "./lib/contextMenu";
import { PickerOverlay } from "./overlay/PickerOverlay";
import "./styles/theme.css";

// 同一个构建产物同时服务两个窗口：
//   index.html?overlay=1 → 全屏透明覆盖窗（只画探测边框）
//   其余                 → 主界面
const isOverlay = new URLSearchParams(window.location.search).get("overlay") === "1";

if (isOverlay) {
  document.documentElement.dataset.overlay = "1";
}

// 页面右键只保留编辑框里的原生菜单（含禁用态但选中了文本的编辑框）
installContextMenuFilter();

createRoot(document.getElementById("root")!).render(
  isOverlay ? (
    <PickerOverlay />
  ) : (
    <StrictMode>
      <App />
    </StrictMode>
  ),
);
