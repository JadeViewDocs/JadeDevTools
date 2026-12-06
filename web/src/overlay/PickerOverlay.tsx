import { motion, useMotionValue, useSpring, type MotionValue } from "motion/react";
import { useEffect, useRef, useState } from "react";

import { subscribeHost, hasJadeBridge, hostApi } from "../lib/bridge";

/** 把 motion value 直接拨到目标值（不播动画），旧版本没有 jump 就退化成 set */
function jump(value: MotionValue<number>, target: number) {
  const candidate = value as unknown as { jump?: (next: number) => void };
  if (typeof candidate.jump === "function") candidate.jump(target);
  else value.set(target);
}

interface OverlayPayload {
  visible: boolean;
  /** pick = 探测时的扩散边框；flash = 高亮闪烁 */
  mode?: "pick" | "flash";
  /** [left, top, right, bottom]，物理屏幕像素 */
  rect?: [number, number, number, number];
  /** 虚拟屏 [x, y, width, height]（物理像素），即覆盖窗覆盖的范围 */
  screen?: [number, number, number, number];
  /** flash 模式的总时长（毫秒） */
  flashMs?: number;
}

interface CursorPayload {
  visible?: boolean;
  x?: number;
  y?: number;
  mode?: "drag" | "click";
  screen?: [number, number, number, number];
}

interface OverlayState {
  x: number;
  y: number;
  w: number;
  h: number;
  mode: "pick" | "flash";
  flashMs: number;
}

/** 覆盖窗页面：把宿主推来的物理矩形换算成 CSS 像素，再用 motion 画边框和指针。 */
export function PickerOverlay() {
  const [frame, setFrame] = useState<OverlayState | null>(null);
  const [pointerVisible, setPointerVisible] = useState(false);
  const [pickMode, setPickMode] = useState<"drag" | "click">("drag");
  const visibleRef = useRef(false);
  // 指针用 motion value 直接驱动 transform，60fps 更新也不触发 React 重渲染；
  // 外面再包一层弹簧，把 16ms 一次的离散跳变抹成连续的移动轨迹。
  const rawX = useMotionValue(-200);
  const rawY = useMotionValue(-200);
  // 阻尼接近临界值（2*sqrt(k*m)≈22），之前 65 是严重过阻尼，所以拖起来发闷
  const pointerX = useSpring(rawX, { stiffness: 3000, damping: 34, mass: 0.04 });
  const pointerY = useSpring(rawY, { stiffness: 3000, damping: 34, mass: 0.04 });

  useEffect(() => {
    const dprOf = () => window.devicePixelRatio || 1;

    const offFrame = subscribeHost<OverlayPayload>("spy-overlay", (payload) => {
      if (!payload?.visible || !payload.rect || !payload.screen) {
        setFrame(null);
        return;
      }
      const [left, top, right, bottom] = payload.rect;
      const [screenX, screenY] = payload.screen;
      // 窗口正好盖住整块虚拟屏，所以「屏幕物理像素 → CSS 像素」只要除以
      // devicePixelRatio；WebView2 的 DPR 已经跟着系统缩放走，宿主不用算 DPI。
      const dpr = dprOf();
      setFrame({
        x: (left - screenX) / dpr,
        y: (top - screenY) / dpr,
        w: Math.max(1, (right - left) / dpr),
        h: Math.max(1, (bottom - top) / dpr),
        mode: payload.mode === "flash" ? "flash" : "pick",
        flashMs: Math.max(120, payload.flashMs ?? 960),
      });
    });

    const offCursor = subscribeHost<CursorPayload>("spy-cursor", (payload) => {
      if (!payload || payload.visible === false || typeof payload.x !== "number" || typeof payload.y !== "number") {
        visibleRef.current = false;
        setPointerVisible(false);
        return;
      }
      const dpr = dprOf();
      setPickMode(payload.mode === "click" ? "click" : "drag");
      const x = (payload.x - (payload.screen?.[0] ?? 0)) / dpr;
      const y = (payload.y - (payload.screen?.[1] ?? 0)) / dpr;
      if (!visibleRef.current) {
        // 首次出现直接把弹簧拨到目标值，避免从上一个位置「飞」过来
        jump(pointerX, x);
        jump(pointerY, y);
        rawX.set(x);
        rawY.set(y);
        visibleRef.current = true;
        setPointerVisible(true);
        return;
      }
      rawX.set(x);
      rawY.set(y);
    });

    return () => {
      offFrame();
      offCursor();
    };
  }, [pointerX, pointerY, rawX, rawY]);

  // 覆盖窗盖在最上层：Esc / 右键在这里直接取消，不依赖宿主轮询是否踩中时机
  useEffect(() => {
    if (!hasJadeBridge()) return;
    const cancel = () => void hostApi.stopPicker().catch(() => {});
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancel();
    };
    const onContextMenu = (event: MouseEvent) => {
      event.preventDefault();
      cancel();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("contextmenu", onContextMenu);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("contextmenu", onContextMenu);
    };
  }, []);

  const isFlash = frame?.mode === "flash";
  const blink = frame ? Math.max(0.24, frame.flashMs / 1000 / 3) : 0.32;

  return (
    <div className="ov-root">
      {frame ? (
        // 只在「出现」时挂载：initial 直接等于目标矩形，所以不会从左上角滑过来；
        // 之后换目标窗口才是 spring 跟随。
        <motion.div
          className={`ov-frame${isFlash ? " is-flash" : ""}`}
          initial={{ x: frame.x, y: frame.y, width: frame.w, height: frame.h, opacity: 1 }}
          animate={
            isFlash
              ? { opacity: [1, 0.12, 1, 0.12, 1] }
              : { x: frame.x, y: frame.y, width: frame.w, height: frame.h, opacity: 1 }
          }
          transition={
            isFlash
              ? { duration: blink, times: [0, 0.35, 0.55, 0.8, 1], repeat: 2, ease: "easeInOut" }
              : {
                  x: { type: "spring", stiffness: 900, damping: 60, mass: 0.5 },
                  y: { type: "spring", stiffness: 900, damping: 60, mass: 0.5 },
                  width: { type: "spring", stiffness: 700, damping: 60 },
                  height: { type: "spring", stiffness: 700, damping: 60 },
                }
          }
          style={{ position: "absolute", left: 0, top: 0, pointerEvents: "none" }}
        >
          {isFlash
            ? null
            : [0, 1, 2].map((index) => (
                <motion.span
                  key={index}
                  className="ov-ring"
                  initial={{ scale: 1, opacity: 0 }}
                  animate={{ scale: [1, 1.055], opacity: [0.75, 0] }}
                  transition={{ duration: 1.3, repeat: Infinity, ease: "easeOut", delay: index * 0.43 }}
                />
              ))}
        </motion.div>
      ) : null}

      {/* 屏幕顶部提示：怎么锁定、怎么取消 */}
      {pointerVisible ? (
        <div className="ov-hint-wrap">
          <motion.div
            className="ov-hint"
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ type: "spring", stiffness: 600, damping: 34 }}
          >
            <kbd>Esc</kbd>
            <span>取消</span>
            <span className="ov-hint__dot" />
            <span>{pickMode === "drag" ? "松开左键锁定窗口" : "单击锁定窗口"}</span>
          </motion.div>
        </div>
      ) : null}

      {/* 探测时替代系统指针：十字准心 + 呼吸扩散环 */}
      {pointerVisible ? (
        <motion.div className="ov-pointer" style={{ x: pointerX, y: pointerY }} initial={false}>
          <motion.span
            className="ov-pointer__pulse"
            initial={{ scale: 0.55, opacity: 0.55 }}
            animate={{ scale: [0.55, 1.9], opacity: [0.55, 0] }}
            transition={{ duration: 1.1, repeat: Infinity, ease: "easeOut" }}
          />
          <svg className="ov-pointer__icon" width="24" height="24" viewBox="0 0 24 24" fill="none">
            <circle cx="12" cy="12" r="3.4" stroke="currentColor" strokeWidth="1.5" />
            <path
              d="M12 0.8V7M12 17v6.2M0.8 12H7M17 12h6.2"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </motion.div>
      ) : null}
    </div>
  );
}
