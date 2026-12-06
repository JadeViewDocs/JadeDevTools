import { useCallback, useSyncExternalStore } from "react";

import type { Store } from "./persist";

/**
 * 把持久化 store 接进 React：返回值与 `useState` 类似，
 * 只是写入会同步落到 localStorage，并通知所有订阅者。
 */
export function usePersist<T extends Record<string, unknown>>(
  store: Store<T>,
): [T, (patch: Partial<T>) => void, () => void] {
  const value = useSyncExternalStore(store.subscribe, store.get, store.get);
  const set = useCallback((patch: Partial<T>) => store.set(patch), [store]);
  const reset = useCallback(() => store.reset(), [store]);
  return [value, set, reset];
}
