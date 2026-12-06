/** 时间戳 / 日期转换与农历、时辰信息（纯函数，便于独立测试） */
import { Calendar, GetHours } from "chinesehours";

export interface DateParts {
  /** YYYY-MM-DD HH:mm:ss.SSS */
  local: string;
  /** YYYY-MM-DDTHH:mm:ss（datetime-local 输入值，按本机时区） */
  inputValue: string;
  utc: string;
  iso: string;
  /** 含时区的完整本地字符串 */
  locale: string;
}

const pad = (n: number, width = 2): string => String(Math.abs(n)).padStart(width, "0");

function formatLocal(date: Date): string {
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`
  );
}

function formatInputValue(date: Date): string {
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

/** 把 Date 拆成多种展示格式 */
export function dateParts(date: Date): DateParts {
  return {
    local: formatLocal(date),
    inputValue: formatInputValue(date),
    utc: date.toISOString().replace("T", " ").replace("Z", " UTC"),
    iso: date.toISOString(),
    locale: date.toLocaleString("zh-CN", { hour12: false }),
  };
}

export type LunarInfo = {
  text: string;
  gzYear: string;
  zodiac: string;
  festival: string;
  term: string;
  shichen: string;
  constellation: string;
};

/** 农历 + 干支 + 生肖 + 时辰。超出 chinesehours 支持范围时返回空串而不抛错 */
export function lunarInfo(date: Date): LunarInfo {
  const empty: LunarInfo = {
    text: "",
    gzYear: "",
    zodiac: "",
    festival: "",
    term: "",
    shichen: "",
    constellation: "",
  };
  const year = date.getFullYear();
  if (year < 1901 || year > 2099) return empty;
  try {
    const lunar = Calendar.solar2lunar(year, date.getMonth() + 1, date.getDate());
    if (typeof lunar === "string") return empty;
    const shichen = GetHours("[地支] [时辰] [时刻]", date).format;
    return {
      text: `${lunar.IMonthCn}${lunar.IDayCn}`,
      gzYear: lunar.gzYear,
      zodiac: lunar.zodiac,
      festival: lunar.festivalName || "",
      term: lunar.Term || "",
      shichen,
      constellation: lunar.constellation || "",
    };
  } catch {
    return empty;
  }
}

export type TimeUnit = "s" | "ms";

/**
 * 自动判断时间戳单位：默认 13 位为毫秒、10 位为秒。
 * 位数模糊时按「落在合理日期区间」来决定，避免 2001 年附近的 10 位毫秒被误判。
 */
export function detectUnit(value: number): TimeUnit {
  const abs = Math.abs(value);
  if (abs >= 1e12) return "ms";
  if (abs >= 1e11) return "s";
  // 1e8 ~ 1e11 之间只有秒能落在合理区间；更小的值（如 1970 年初的毫秒）按毫秒处理
  if (abs >= 1e8) return "s";
  return "ms";
}

/** 把用户输入的时间戳（字符串）按指定或自动单位换算成 Date；无效返回 null */
export function parseTimestamp(raw: string, unit: TimeUnit | "auto"): Date | null {
  const text = raw.trim();
  if (!text || !/^-?\d+(\.\d+)?$/.test(text)) return null;
  const value = Number(text);
  if (!Number.isFinite(value)) return null;
  const resolved = unit === "auto" ? detectUnit(value) : unit;
  const ms = resolved === "s" ? value * 1000 : value;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** 按指定单位把 Date 转成时间戳字符串 */
export function formatTimestamp(date: Date, unit: TimeUnit, digits = 0): string {
  const ms = date.getTime();
  const value = unit === "s" ? ms / 1000 : ms;
  return value.toFixed(unit === "s" ? Math.min(6, Math.max(0, digits)) : 0);
}

/** 把 datetime-local 的值（YYYY-MM-DDTHH:mm:ss，本机时区）解析成 Date */
export function parseLocalInput(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** NTP 与本机时钟的偏差（毫秒，正数表示网络时间更快） */
export function clockOffset(utcMs: number, localMs = Date.now()): number {
  return Math.round(utcMs - localMs);
}

export function formatOffset(offsetMs: number): string {
  const sign = offsetMs >= 0 ? "+" : "-";
  return `${sign}${Math.abs(offsetMs)} ms`;
}
