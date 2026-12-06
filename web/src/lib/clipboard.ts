import { hostApi } from "./bridge";

/**
 * 复制到剪贴板：优先用 WebView 的 navigator.clipboard，
 * 被权限拦下来就退回宿主 `clipboard_write_text`。
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // ignore and fall back to host
  }
  try {
    await hostApi.writeClipboard(text);
    return true;
  } catch {
    return false;
  }
}
