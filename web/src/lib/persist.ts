/**
 * 通用持久化模块（localStorage 后端）。
 *
 * 用法：
 *   const prefs = defineStore("spy.panel", { hideSelf: true, ... });
 *   prefs.get(); prefs.set({ hideSelf: false }); prefs.subscribe(fn);
 *
 * 约定：
 * - 每个 store 有独立 key，统一加 `jadedevtools:` 前缀，避免与别的应用/临时键冲突。
 * - 读取时**和默认值合并**，并按默认值的类型过滤，所以以后给 store 加字段
 *   （老用户没存过这个字段）不会拿到 undefined，也不会被脏数据污染。
 * - 带 version：结构不兼容时直接回落到默认值，而不是崩在 JSON 解析之后。
 * - 以后要持久化别的东西，新建一个 store 即可，不要在业务代码里直接摸 localStorage。
 */

const PREFIX = "jadedevtools";

type StoreShape = Record<string, unknown>;

interface StoredPayload<T> {
  version: number;
  value: Partial<T>;
}

export interface Store<T extends StoreShape> {
  /** 实际使用的 localStorage key */
  readonly key: string;
  get(): T;
  set(patch: Partial<T>): T;
  replace(value: T): T;
  reset(): T;
  subscribe(listener: (value: T) => void): () => void;
}

export interface StoreOptions {
  /** 结构版本，默认 1。不兼容的旧数据会被丢弃并回落到默认值 */
  version?: number;
}

function safeStorage(): Storage | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    // 隐私模式/被禁用时会直接抛
    return null;
  }
}

export function defineStore<T extends StoreShape>(
  key: string,
  defaults: T,
  options: StoreOptions = {},
): Store<T> {
  const version = options.version ?? 1;
  const storageKey = `${PREFIX}:${key}`;
  const fields = Object.keys(defaults);
  let cache: T | null = null;
  const listeners = new Set<(value: T) => void>();

  /** 只保留默认值里存在的字段，且类型必须一致 */
  const sanitize = (raw: unknown): T => {
    const next = { ...defaults };
    if (!raw || typeof raw !== "object") return next;
    for (const field of fields) {
      const value = (raw as StoreShape)[field];
      if (value !== undefined && typeof value === typeof defaults[field]) {
        (next as StoreShape)[field] = value;
      }
    }
    return next;
  };

  const get = (): T => {
    if (cache) return cache;
    const storage = safeStorage();
    if (!storage) {
      cache = { ...defaults };
      return cache;
    }
    try {
      const raw = storage.getItem(storageKey);
      if (!raw) {
        cache = { ...defaults };
        return cache;
      }
      const parsed = JSON.parse(raw) as StoredPayload<T>;
      cache = parsed && parsed.version === version ? sanitize(parsed.value) : { ...defaults };
    } catch {
      cache = { ...defaults };
    }
    return cache;
  };

  const notify = (value: T): void => {
    for (const listener of [...listeners]) {
      try {
        listener(value);
      } catch (error) {
        console.error(`[persist] 订阅者抛错 (${storageKey})`, error);
      }
    }
  };

  const write = (value: T): T => {
    cache = value;
    const storage = safeStorage();
    if (storage) {
      try {
        storage.setItem(storageKey, JSON.stringify({ version, value } satisfies StoredPayload<T>));
      } catch {
        // 配额满/被禁用：内存里仍然生效，不打断界面
      }
    }
    notify(value);
    return value;
  };

  return {
    key: storageKey,
    get,
    set(patch) {
      return write(sanitize({ ...get(), ...patch }));
    },
    replace(value) {
      return write(sanitize(value));
    },
    reset() {
      const storage = safeStorage();
      try {
        storage?.removeItem(storageKey);
      } catch {
        // ignore
      }
      // 真·清除：不把默认值再写回存储，让「从没设置过」和「重置过」等价
      cache = { ...defaults };
      notify(cache);
      return cache;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
