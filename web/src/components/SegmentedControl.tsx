import { useId, type MouseEvent, type ReactNode } from "react";
import { LayoutGroup, motion, useReducedMotionConfig } from "motion/react";

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  icon?: ReactNode;
  disabled?: boolean;
  title?: string;
}

interface SegmentedControlProps<T extends string> {
  label: string;
  value: T;
  options: ReadonlyArray<SegmentedOption<T>>;
  /** 第二参数是点击事件，供需要点击坐标的调用方使用（普通选项可忽略） */
  onChange: (value: T, event: MouseEvent<HTMLButtonElement>) => void;
  className?: string;
  role?: "group" | "tablist";
}

/**
 * 凹槽轨道 + 滑动圆头（iOS 分段控件的做法）。
 * 用 layoutId 做共享布局动画，切换时圆头在选项之间滑过去，而不是整块重绘。
 */
export function SegmentedControl<T extends string>({
  label,
  value,
  options,
  onChange,
  className,
  role = "group",
}: SegmentedControlProps<T>) {
  const groupId = useId();
  const reducedMotion = useReducedMotionConfig();

  return (
    <LayoutGroup id={groupId}>
      <div className={className ? `segmented ${className}` : "segmented"} role={role} aria-label={label}>
        {options.map((option) => {
          const active = value === option.value;
          return (
            <button
              key={option.value}
              type="button"
              className="segmented__item"
              role={role === "tablist" ? "tab" : undefined}
              aria-pressed={role === "tablist" ? undefined : active}
              aria-selected={role === "tablist" ? active : undefined}
              disabled={option.disabled}
              title={option.title}
              onClick={(event) => {
                if (!active && !option.disabled) onChange(option.value, event);
              }}
            >
              {active ? (
                <motion.span
                  className="segmented__indicator"
                  layoutId="segmented-selection"
                  initial={false}
                  transition={reducedMotion ? { duration: 0 } : { type: "spring", stiffness: 210, damping: 26, mass: 1 }}
                  aria-hidden="true"
                />
              ) : null}
              <span className="segmented__label">
                {option.icon ? <span className="segmented__icon">{option.icon}</span> : null}
                {option.label}
              </span>
            </button>
          );
        })}
      </div>
    </LayoutGroup>
  );
}
