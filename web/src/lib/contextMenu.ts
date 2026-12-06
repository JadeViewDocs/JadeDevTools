/**
 * 页面右键菜单：只在编辑框里保留浏览器原生菜单。
 *
 * 用冒泡阶段的 contextmenu 监听统一拦掉默认菜单，再按右键命中的元素放行；
 * 不用宿主的 allow_right_click / jade-allow-contextmenu，那套是按 WebView 和属性
 * 静态配置的，改起来要动宿主、而且对 disabled 元素有硬限制。
 *
 * 放行条件：命中 input / textarea / contenteditable，或它们的子元素。
 * disabled 编辑框也照常放行——只要里面有选中的文本，右键就能弹出复制菜单。
 */

const EDITABLE_SELECTOR = "input, textarea, [contenteditable]";

/** 在 createRoot 之前调用一次；事件委托天然覆盖之后挂载的节点 */
export function installContextMenuFilter(): void {
  document.addEventListener("contextmenu", (event) => {
    const target = event.target;
    if (target instanceof Element && target.closest(EDITABLE_SELECTOR)) return;
    event.preventDefault();
  });
}
