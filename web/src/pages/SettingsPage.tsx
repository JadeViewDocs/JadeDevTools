import { Moon, Monitor, Sun, Terminal } from "lucide-react";
import type { MouseEvent } from "react";

import { SegmentedControl } from "../components/SegmentedControl";
import type { AppInfo } from "../lib/types";

const THEME_OPTIONS = [
  { value: "light", label: "浅色", icon: <Sun size={13} /> },
  { value: "dark", label: "深色", icon: <Moon size={13} /> },
  { value: "system", label: "跟随系统", icon: <Monitor size={13} /> },
] as const;

const MATERIAL_OPTIONS = [
  { value: "default", label: "默认" },
  { value: "mica", label: "云母" },
  { value: "acrylic", label: "亚克力" },
] as const;

interface SettingsPageProps {
  themePref: "light" | "dark" | "system";
  appInfo: AppInfo | null;
  topmost: boolean;
  onChangeTheme: (pref: "light" | "dark" | "system", event?: MouseEvent<HTMLButtonElement>) => void;
  onToggleTopmost: () => void;
  onOpenDevtools: () => void;
  material: string;
  materialsSupported: boolean;
  onChangeMaterial: (material: string) => void;
}

export function SettingsPage({
  themePref,
  appInfo,
  topmost,
  onChangeTheme,
  onToggleTopmost,
  onOpenDevtools,
  material,
  materialsSupported,
  onChangeMaterial,
}: SettingsPageProps) {
  return (
    <div className="page-scroll">
      <div className="page-container">
        <div className="prop-card">
          <div className="prop-card__head">外观与窗口行为</div>
          <table className="prop-table">
            <tbody>
              <tr>
                <th>界面主题</th>
                <td>
                  <SegmentedControl
                    label="界面主题"
                    value={themePref}
                    options={THEME_OPTIONS}
                    onChange={(pref, event) => onChangeTheme(pref, event)}
                  />
                </td>
              </tr>
              <tr>
                <th>背景材质</th>
                <td>
                  <SegmentedControl
                    label="背景材质"
                    value={material}
                    options={MATERIAL_OPTIONS.map((option) => ({
                      ...option,
                      disabled: option.value !== "default" && !materialsSupported,
                      title: option.value === "default" ? "不透明底色" : "Windows 11 系统背景材质",
                    }))}
                    onChange={(next) => onChangeMaterial(next)}
                  />
                  {materialsSupported ? null : (
                    <div style={{ marginTop: 6, fontSize: 11.5, color: "var(--text-3)" }}>
                      仅 Windows 11 支持系统背景材质，当前系统只能用默认底色。
                    </div>
                  )}
                </td>
              </tr>
              <tr>
                <th>窗口置顶</th>
                <td>
                  <button type="button" className={`btn${topmost ? " btn--primary" : ""}`} onClick={onToggleTopmost}>
                    {topmost ? "已开启置顶" : "未开启置顶"}
                  </button>
                </td>
              </tr>
              <tr>
                <th>前端调试</th>
                <td>
                  <button type="button" className="btn" onClick={onOpenDevtools}>
                    <Terminal size={13.5} />
                    打开 WebView2 DevTools
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="prop-card">
          <div className="prop-card__head">JadeView 运行时信息</div>
          <table className="prop-table">
            <tbody>
              <tr>
                <th>应用名称</th>
                <td className="mono">{appInfo?.title ?? "JadeDevTools"} v{appInfo?.version ?? "0.1.0"}</td>
              </tr>
              <tr>
                <th>JadeView 版本</th>
                <td className="mono">{appInfo?.jadeVersion ?? "未连接宿主"}</td>
              </tr>
              <tr>
                <th>WebView2 引擎</th>
                <td className="mono">{appInfo?.webviewVersion ?? "-"}</td>
              </tr>
              <tr>
                <th>标题栏模式</th>
                <td className="mono">BarOverlay ({appInfo?.titlebarHeight ?? 48} DIP)</td>
              </tr>
              <tr>
                <th>Window / WebView ID</th>
                <td className="mono">
                  Window #{appInfo?.windowId ?? "-"} / WebView #{appInfo?.webviewId ?? "-"} (PID {appInfo?.pid ?? "-"})
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
