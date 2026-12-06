/**
 * 主题切换的「圆形揭示」（参考 TF3MoneyModifier-activation）。
 *
 * 为什么要 View Transitions：要让「新界面在圆内、旧界面在圆外」，必须同时存在
 * 两份渲染结果；浏览器只有在 View Transition 期间才会为旧画面留合成器快照。
 * 纯色圆盘只是遮罩，不是揭示。
 *
 * 两个关键坑：
 *   1. 不要在回调里 await。startViewTransition 的回调会等 Promise，等 React
 *      渲染会变成明显卡顿。这里在回调里同步写 <html data-theme>，React 随后追平；
 *   2. transition.ready 可能永远不 resolve（内核支持 API 但快照失败），
 *      所以挂超时兜底：界面此时已经是新主题，最多是没动画，不会「点了没反应」。
 */

export type ThemePref = "light" | "dark" | "system";
export type ThemeSwitchOrigin = { x: number; y: number };

type ViewTransitionLike = { ready: Promise<void>; finished: Promise<void> };
type DocumentWithViewTransition = Document & {
  startViewTransition?: (callback: () => void) => ViewTransitionLike;
};

/** 同步落 DOM：所有分支（含降级）都必须走这里，否则「点了没反应」 */
export function applyDocumentTheme(theme: "dark" | "light"): void {
  const root = document.documentElement;
  if (root.dataset.theme === theme) return;
  const committing = root.hasAttribute("data-theme-committing");
  root.setAttribute("data-theme-committing", "");
  try {
    root.dataset.theme = theme;
    // 强制同步布局，让新主题的令牌在 View Transition 拍快照前生效
    void root.offsetWidth;
  } finally {
    if (!committing) root.removeAttribute("data-theme-committing");
  }
}

/** 「跟随系统」在当前系统下落到哪个深浅 */
export function resolvesDark(pref: string): boolean {
  if (pref === "dark") return true;
  if (pref === "light") return false;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
}

export function prefersReducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/**
 * 以 origin 为圆心扩散到整窗。
 *
 * @param theme 目标主题偏好（含 system）
 * @param apply 真正落偏好的回调（更新 React 状态 / localStorage / 通知宿主）
 */
export function revealTheme(
  theme: ThemePref,
  apply: () => void,
  options: { origin?: ThemeSwitchOrigin; reducedMotion?: boolean } = {},
): void {
  const doc = document as DocumentWithViewTransition;
  const start = doc.startViewTransition;
  const applyTheme = () => {
    applyDocumentTheme(resolvesDark(theme) ? "dark" : "light");
    apply();
  };

  // 生效深浅没变就别动画：例如系统本就是深色，用户再点「深色」，偏好变了但画面没变
  const alreadyDark = document.documentElement.dataset.theme === "dark";
  if (alreadyDark === resolvesDark(theme)) {
    applyTheme();
    return;
  }

  if ((options.reducedMotion ?? prefersReducedMotion()) || typeof start !== "function") {
    applyTheme();
    return;
  }

  const x = options.origin?.x ?? window.innerWidth / 2;
  const y = options.origin?.y ?? window.innerHeight / 2;
  const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
  const clip = (r: number) => `circle(${r}px at ${x}px ${y}px)`;

  let transition: ViewTransitionLike;
  try {
    transition = start.call(doc, () => {
      applyTheme();
    });
  } catch {
    // 正处在另一个过渡里等内核错误：直接切换，主题仍然生效
    applyTheme();
    return;
  }

  // 快照失败时 ready 可能不 resolve；只负责清 timer，不回滚主题
  const guard = window.setTimeout(() => {}, 1200);
  transition.ready
    .then(() => {
      window.clearTimeout(guard);
      document.documentElement.animate(
        {
          // 三段：先在点击处停一个小圆，让扩散方向看得清，再铺满整窗
          clipPath: [clip(0), clip(140), clip(radius)],
        },
        {
          duration: 620,
          easing: "cubic-bezier(0.65, 0, 0.35, 1)",
          pseudoElement: "::view-transition-new(root)",
        },
      );
    })
    .catch(() => {
      window.clearTimeout(guard);
    });
}

/** 从鼠标/键盘事件取扩散圆心：键盘触发时 clientX/Y 为 0，退回目标中心 */
export function originFromEvent(event: {
  clientX: number;
  clientY: number;
  currentTarget: HTMLElement;
}): ThemeSwitchOrigin {
  const rect = event.currentTarget.getBoundingClientRect();
  return {
    x: event.clientX || rect.left + rect.width / 2,
    y: event.clientY || rect.top + rect.height / 2,
  };
}
