/**
 * 自绘日期时间选择器，替换原生 input[type=datetime-local]。
 *
 * 原生弹层是浏览器灰底 + 白方块 + 蓝字，无法用 CSS 定制，和项目的 macOS
 * 受光材质完全割裂。这里自绘：月历 + 时分秒滚轮列，弹层挂到 body，
 * 避免被卡片容器的 overflow 裁掉。对外仍使用 YYYY-MM-DDTHH:mm:ss 字符串，
 * 与 lib/timestamp 的 parseLocalInput 完全兼容。
 */

import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion, useReducedMotionConfig, type Transition } from "motion/react";

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];
const YEAR_PAGE_SIZE = 12;
type CalendarMode = "day" | "year";
const FADE: Transition = { duration: 0.28, ease: [0.32, 0.72, 0, 1] };
const pad = (n: number): string => String(n).padStart(2, "0");
const clamp = (n: number, min: number, max: number): number => Math.max(min, Math.min(max, n));
/** 让当前年份落在 12 年网格的中间格，而不是贴边 */
const yearPageOf = (year: number): number => year - Math.floor(YEAR_PAGE_SIZE / 2) + 1;

/** 解析 YYYY-MM-DDTHH:mm:ss（秒可省略）；无效返回 null */
function parseInput(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value);
  if (!m) return null;
  const date = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? "0"));
  return Number.isNaN(date.getTime()) ? null : date;
}

function serialize(date: Date): string {
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** 单列滚轮：选中项居中高亮，点击即选 */
function TimeColumn({ count, value, onChange, label }: {
  count: number;
  value: number;
  onChange: (value: number) => void;
  label: string;
}) {
  const ref = useRef<HTMLDivElement>(null);

  // 直接算 scrollTop 居中，不用 scrollIntoView，避免连带滚动外层页面
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const selected = el.querySelector<HTMLElement>('[data-selected="true"]');
    if (!selected) return;
    el.scrollTop = selected.offsetTop - el.clientHeight / 2 + selected.clientHeight / 2;
  }, [value]);

  return (
    <div className="dt-time__col" ref={ref} role="listbox" aria-label={label} tabIndex={0}
      onKeyDown={(event) => {
        const step = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
        if (step) { event.preventDefault(); onChange((value + step + count) % count); }
      }}>
      {Array.from({ length: count }, (_, index) => index).map((n) => (
        <button key={n} type="button" data-selected={n === value}
          className={n === value ? "dt-time__item is-selected" : "dt-time__item"}
          role="option" aria-selected={n === value} tabIndex={-1}
          onClick={() => onChange(n)}>
          {pad(n)}
        </button>
      ))}
    </div>
  );
}

export function DateTimePicker({ value, onChange, label = "日期时间" }: {
  value: string;
  onChange: (value: string) => void;
  label?: string;
}) {
  const parsed = parseInput(value);
  const anchor = parsed ?? new Date();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState(() => ({ year: anchor.getFullYear(), month: anchor.getMonth() }));
  const [mode, setMode] = useState<CalendarMode>("day");
  const [yearPage, setYearPage] = useState(() => yearPageOf(anchor.getFullYear()));
  const [pos, setPos] = useState({ top: 0, left: 0, shown: false });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const reduceMotion = useReducedMotionConfig();
  const shown = open;

  // 每次打开都把视图定位到当前值（或今天），并回到月视图
  useEffect(() => {
    if (open) {
      setView({ year: anchor.getFullYear(), month: anchor.getMonth() });
      setMode("day");
      setYearPage(yearPageOf(anchor.getFullYear()));
    }
    // anchor 由 value 派生，只在打开瞬间取一次，避免每次渲染重定位
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useLayoutEffect(() => {
    if (!shown) { setPos((prev) => ({ ...prev, shown: false })); return; }
    const trigger = triggerRef.current?.getBoundingClientRect();
    const pop = popRef.current?.getBoundingClientRect();
    if (!trigger || !pop) return;
    const below = trigger.bottom + 6;
    const top = below + pop.height <= window.innerHeight - 8
      ? below : Math.max(8, trigger.top - 6 - pop.height);
    setPos({
      top,
      left: clamp(trigger.left, 8, Math.max(8, window.innerWidth - pop.width - 8)),
      shown: true,
    });
  }, [shown]);

  useEffect(() => {
    if (!shown) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!popRef.current?.contains(target) && !triggerRef.current?.contains(target)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus({ preventScroll: true });
      }
    };
    const close = () => setOpen(false);
    // 滚轮列把选中项滚到中央时自身会派发 scroll；它在捕获阶段也会冒泡到
    // window，若一律关闭，弹层刚打开就被自己的初始化滚动关掉了。
    const closeOnScroll = (event: Event) => {
      if (event.target instanceof Node && popRef.current?.contains(event.target)) return;
      close();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", closeOnScroll, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", closeOnScroll, true);
    };
  }, [shown]);

  const emit = (year: number, month: number, day: number, hours: number, minutes: number, seconds: number) => {
    // 用构造函数一次性规整跨月/溢出的日期，而不是逐个 setter
    onChange(serialize(new Date(year, month, day, hours, minutes, seconds)));
  };

  const today = new Date();
  const firstWeekday = (new Date(view.year, view.month, 1).getDay() + 6) % 7; // 周一为一周起点
  const cells = Array.from({ length: 42 }, (_, index) =>
    new Date(view.year, view.month, 1 - firstWeekday + index));
  const selected = parsed;

  const shiftMonth = (delta: number) => {
    const next = new Date(view.year, view.month + delta, 1);
    setView({ year: next.getFullYear(), month: next.getMonth() });
  };

  const shiftPage = (delta: number) => {
    if (mode === "year") {
      setYearPage((page) => page + delta * YEAR_PAGE_SIZE);
      return;
    }
    shiftMonth(delta);
  };

  const years = Array.from({ length: YEAR_PAGE_SIZE }, (_, index) => yearPage + index);

  const triggerText = parsed
    ? `${parsed.getFullYear()}/${pad(parsed.getMonth() + 1)}/${pad(parsed.getDate())}  ` +
      `${pad(parsed.getHours())}:${pad(parsed.getMinutes())}:${pad(parsed.getSeconds())}`
    : "选择日期时间";

  return (
    <>
      <button ref={triggerRef} type="button" className="form-input dt-trigger"
        title={triggerText} aria-label={`${label}，当前 ${triggerText}`}
        aria-haspopup="dialog" aria-expanded={shown}
        onClick={() => setOpen((previous) => !previous)}>
        <CalendarDays className="dt-trigger__icon" size={13} />
        <span className={parsed ? "dt-trigger__text" : "dt-trigger__text is-empty"}>{triggerText}</span>
        <ChevronDown className="dt-trigger__chevron" size={11} />
      </button>

      {typeof document !== "undefined" && createPortal(<AnimatePresence>
        {shown && <motion.div ref={popRef} className="dt-pop" role="dialog" aria-label={label}
          style={{ top: pos.top, left: pos.left, visibility: pos.shown ? "visible" : "hidden" }}
          initial={{ opacity: 0, y: -5, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -5, scale: 0.97 }}
          transition={reduceMotion ? { duration: 0 } : FADE}>
          <div className="dt-pop__head">
            <button type="button" className="dt-nav"
              aria-label={mode === "year" ? "上十二年" : "上个月"} onClick={() => shiftPage(-1)}>
              <ChevronLeft size={14} />
            </button>
            {mode === "year" ? (
              <button type="button" className="dt-title" aria-label="返回月历"
                onClick={() => setMode("day")}>
                {yearPage}–{yearPage + YEAR_PAGE_SIZE - 1}
              </button>
            ) : (
              <button type="button" className="dt-title" aria-label="选择年份"
                onClick={() => {
                  setYearPage(yearPageOf(view.year));
                  setMode("year");
                }}>
                {view.year}年{view.month + 1}月
              </button>
            )}
            <button type="button" className="dt-nav"
              aria-label={mode === "year" ? "下十二年" : "下个月"} onClick={() => shiftPage(1)}>
              <ChevronRight size={14} />
            </button>
          </div>

          <div className="dt-pop__body">
            <div className="dt-cal">
              {mode === "year" ? (
                <div className="dt-cal__years" role="listbox" aria-label="选择年份">
                  {years.map((year) => {
                    const isCurrent = year === today.getFullYear();
                    const isActive = year === view.year;
                    return (
                      <button key={year} type="button"
                        className={[
                          "dt-cal__year",
                          isCurrent ? "is-current" : "",
                          isActive ? "is-active" : "",
                        ].filter(Boolean).join(" ")}
                        role="option" aria-selected={isActive}
                        onClick={() => {
                          setView((previous) => ({ ...previous, year }));
                          setMode("day");
                        }}>
                        {year}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <>
                  <div className="dt-cal__dow">
                    {WEEKDAYS.map((day) => <span key={day}>{day}</span>)}
                  </div>
                  <div className="dt-cal__grid">
                    {cells.map((cell) => {
                      const outside = cell.getMonth() !== view.month;
                      const isSelected = selected ? sameDay(cell, selected) : false;
                      const isToday = sameDay(cell, today);
                      return (
                        <button key={`${cell.getFullYear()}-${cell.getMonth()}-${cell.getDate()}`}
                          type="button"
                          className={[
                            "dt-cal__day",
                            outside ? "is-outside" : "",
                            isToday ? "is-today" : "",
                            isSelected ? "is-selected" : "",
                          ].filter(Boolean).join(" ")}
                          aria-label={`${cell.getFullYear()}年${cell.getMonth() + 1}月${cell.getDate()}日`}
                          aria-pressed={isSelected}
                          onClick={() => {
                            emit(cell.getFullYear(), cell.getMonth(), cell.getDate(),
                              anchor.getHours(), anchor.getMinutes(), anchor.getSeconds());
                            setView({ year: cell.getFullYear(), month: cell.getMonth() });
                          }}>
                          {cell.getDate()}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>

            <div className="dt-time" aria-label="时间">
              <TimeColumn count={24} value={anchor.getHours()} label="小时"
                onChange={(hours) => emit(anchor.getFullYear(), anchor.getMonth(), anchor.getDate(),
                  hours, anchor.getMinutes(), anchor.getSeconds())} />
              <span className="dt-time__sep">:</span>
              <TimeColumn count={60} value={anchor.getMinutes()} label="分钟"
                onChange={(minutes) => emit(anchor.getFullYear(), anchor.getMonth(), anchor.getDate(),
                  anchor.getHours(), minutes, anchor.getSeconds())} />
              <span className="dt-time__sep">:</span>
              <TimeColumn count={60} value={anchor.getSeconds()} label="秒"
                onChange={(seconds) => emit(anchor.getFullYear(), anchor.getMonth(), anchor.getDate(),
                  anchor.getHours(), anchor.getMinutes(), seconds)} />
            </div>
          </div>

          <div className="dt-pop__foot">
            <button type="button" className="btn btn--tiny" onClick={() => { onChange(""); setOpen(false); }}>清除</button>
            <button type="button" className="btn btn--tiny" onClick={() => {
              emit(today.getFullYear(), today.getMonth(), today.getDate(),
                today.getHours(), today.getMinutes(), today.getSeconds());
              setView({ year: today.getFullYear(), month: today.getMonth() });
              setOpen(false);
            }}>今天</button>
          </div>
        </motion.div>}
      </AnimatePresence>, document.body)}
    </>
  );
}
