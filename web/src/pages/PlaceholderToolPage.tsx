import { Layers } from "lucide-react";
import { useNavigate } from "react-router-dom";

import type { ToolRoute } from "../lib/routes";

export function PlaceholderToolPage({ route }: { route: ToolRoute }) {
  const navigate = useNavigate();

  return (
    <div className="page-scroll">
      <div className="page-container">
        <div className="prop-card" style={{ padding: 36, textAlign: "center" }}>
          <div
            style={{
              width: 52,
              height: 52,
              borderRadius: 14,
              background: "var(--accent-soft)",
              color: "var(--accent)",
              display: "inline-grid",
              placeItems: "center",
              marginBottom: 14,
            }}
          >
            <Layers size={24} />
          </div>
          <p style={{ margin: "0 0 18px", color: "var(--text-2)", fontSize: 13 }}>{route.subtitle}</p>
          <div style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
            <span className="badge badge--accent mono">Route: {route.path}</span>
            <span className="badge">预留多路由模块 · 待开发</span>
          </div>
          <div style={{ marginTop: 22 }}>
            <button type="button" className="btn btn--primary" onClick={() => navigate("/window-spy")}>
              返回窗口探测工具
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
