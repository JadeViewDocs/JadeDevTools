import { Check, ChevronDown, Clock3, Copy, Globe2, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";

import { DateTimePicker } from "../components/DateTimePicker";
import { SegmentedControl } from "../components/SegmentedControl";
import { hasJadeBridge, hostApi } from "../lib/bridge";
import { copyToClipboard } from "../lib/clipboard";
import { timestampWorkspaceStore, type TimestampWorkspace } from "../lib/stores";
import {
  clockOffset,
  dateParts,
  detectUnit,
  formatOffset,
  formatTimestamp,
  lunarInfo,
  parseLocalInput,
  parseTimestamp,
} from "../lib/timestamp";

type NtpState = {
  loading: boolean;
  utcMs: number | null;
  server: string;
  checkedAt: number | null;
  error: string | null;
};

const NTP_SERVERS = [
  { value: "", label: "内置服务器" },
  { value: "ntp.aliyun.com", label: "阿里云" },
  { value: "ntp.tencent.com", label: "腾讯云" },
  { value: "ntp.ntsc.ac.cn", label: "国家授时中心" },
  { value: "time.windows.com", label: "Windows" },
  { value: "time.cloudflare.com", label: "Cloudflare" },
];

const pad = (n: number): string => String(n).padStart(2, "0");

function formatClock(date: Date, withMs = true): string {
  const base = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  return withMs ? `${base}.${String(date.getMilliseconds()).padStart(3, "0")}` : base;
}

function formatDateLabel(date: Date): string {
  return `${date.getFullYear()}年${pad(date.getMonth() + 1)}月${pad(date.getDate())}日`;
}

/** NTP 时钟：用拿到网络时间戳那一刻的本地时间做基准，之后靠本地时钟平滑推进 */
function NtpDerivedClock({ baseUtcMs, baseLocalMs }: { baseUtcMs: number; baseLocalMs: number }) {
  const [now, setNow] = useState(() => new Date(baseUtcMs + (Date.now() - baseLocalMs)));
  useEffect(() => {
    setNow(new Date(baseUtcMs + (Date.now() - baseLocalMs)));
    const timer = window.setInterval(() => {
      setNow(new Date(baseUtcMs + (Date.now() - baseLocalMs)));
    }, 100);
    return () => window.clearInterval(timer);
  }, [baseUtcMs, baseLocalMs]);
  return (
    <>
      <div className="ts-clock__time">{formatClock(now)}</div>
      <div className="ts-clock__date">{formatDateLabel(now)} · UTC 基准推算</div>
    </>
  );
}

export function TimestampPage() {
  const [workspace, setWorkspace] = useState<TimestampWorkspace>(() => ({ ...timestampWorkspaceStore.get() }));
  const [now, setNow] = useState(() => new Date());
  const [notice, setNotice] = useState<string | null>(null);
  const [ntp, setNtp] = useState<NtpState>({ loading: false, utcMs: null, server: "", checkedAt: null, error: null });
  const [ntpBase, setNtpBase] = useState<{ utcMs: number; localMs: number } | null>(null);
  const noticeTimer = useRef<number | undefined>(undefined);
  const latestWorkspace = useRef(workspace);
  const ntpRequestId = useRef(0);
  const selectRequestId = useRef(0);

  const flash = useCallback((message: string) => {
    setNotice(message);
    window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 1600);
  }, []);

  const patch = useCallback((partial: Partial<TimestampWorkspace>) => {
    setWorkspace((prev) => ({ ...prev, ...partial }));
  }, []);

  // 实时本地时钟
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 100);
    return () => window.clearInterval(timer);
  }, []);

  // 工作区持久化：切页时补写最后一次修改
  useEffect(() => {
    latestWorkspace.current = workspace;
    const timer = window.setTimeout(() => timestampWorkspaceStore.set(workspace), 250);
    return () => window.clearTimeout(timer);
  }, [workspace]);
  useEffect(() => () => {
    window.clearTimeout(noticeTimer.current);
    timestampWorkspaceStore.set(latestWorkspace.current);
  }, []);

  // NTP 结果事件（宿主后台线程查询完回推）
  useEffect(() => {
    if (!hasJadeBridge()) return;
    return hostApi.onNtpResult((data) => {
      if (data.requestId !== String(ntpRequestId.current)) return;
      if (data.ok && typeof data.utcMs === "number") {
        const localMs = Date.now();
        setNtp({
          loading: false,
          utcMs: data.utcMs,
          server: data.server ?? "",
          checkedAt: localMs,
          error: null,
        });
        setNtpBase({ utcMs: data.utcMs, localMs });
      } else {
        setNtp((prev) => ({ ...prev, loading: false, error: data.error || "NTP 查询失败" }));
      }
    });
  }, []);

  // 原生选择菜单的结果（NTP 服务器）
  useEffect(() => {
    if (!hasJadeBridge()) return;
    return hostApi.onSelectMenuResult((data) => {
      if (data.requestId !== String(selectRequestId.current)) return;
      patch({ ntpServer: data.value });
    });
  }, [patch]);

  const openServerMenu = useCallback(async (event: MouseEvent<HTMLButtonElement>) => {
    if (!hasJadeBridge()) return;
    const rect = event.currentTarget.getBoundingClientRect();
    selectRequestId.current += 1;
    try {
      await hostApi.showSelectMenu({
        items: NTP_SERVERS.map((server) => ({ value: server.value, label: server.label })),
        selected: workspace.ntpServer,
        requestId: String(selectRequestId.current),
        x: rect.left,
        y: rect.bottom + 2,
      });
    } catch (error) {
      flash((error as Error).message);
    }
  }, [workspace.ntpServer, flash]);

  const refreshNtp = useCallback(async () => {
    if (!hasJadeBridge()) {
      flash("需要在 JadeView 宿主中使用 NTP 时间");
      return;
    }
    ntpRequestId.current += 1;
    setNtp((prev) => ({ ...prev, loading: true, error: null }));
    try {
      await hostApi.getNtpTime(workspace.ntpServer, String(ntpRequestId.current));
    } catch (error) {
      setNtp((prev) => ({ ...prev, loading: false, error: (error as Error).message }));
    }
  }, [workspace.ntpServer, flash]);

  // 首次进入自动取一次网络时间
  useEffect(() => {
    void refreshNtp();
    // 只在挂载时自动取一次，后续由用户手动刷新
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 时间戳 → 日期（把输入框当输入源）
  const fromTimestamp = useMemo(() => parseTimestamp(workspace.input, workspace.unit), [workspace.input, workspace.unit]);
  const fromParts = useMemo(() => (fromTimestamp ? dateParts(fromTimestamp) : null), [fromTimestamp]);
  const fromLunar = useMemo(() => (fromTimestamp ? lunarInfo(fromTimestamp) : null), [fromTimestamp]);
  const detected = useMemo(() => {
    if (workspace.unit !== "auto" || !/^-?\d+$/.test(workspace.input.trim())) return null;
    return detectUnit(Number(workspace.input.trim()));
  }, [workspace.input, workspace.unit]);

  // 日期 → 时间戳
  const [dateInput, setDateInput] = useState(() => dateParts(new Date()).inputValue);
  const dateValue = useMemo(() => parseLocalInput(dateInput), [dateInput]);
  const dateLunar = useMemo(() => (dateValue ? lunarInfo(dateValue) : null), [dateValue]);

  const localLunar = useMemo(() => lunarInfo(now), [now]);

  const copy = async (value: string, what: string) => {
    if (!value) return;
    if (await copyToClipboard(value)) flash(`已复制${what}`);
    else flash("复制失败");
  };

  const useNow = () => {
    const current = Date.now();
    patch({ input: String(current), unit: "ms" });
    setDateInput(dateParts(new Date(current)).inputValue);
  };

  const resultRows: Array<[string, string]> = fromTimestamp
    ? [
        ["时间戳（毫秒）", formatTimestamp(fromTimestamp, "ms")],
        ["时间戳（秒）", formatTimestamp(fromTimestamp, "s", workspace.precision)],
        ["本地时间", fromParts!.local],
        ["UTC 时间", fromParts!.utc],
        ["ISO 8601", fromParts!.iso],
      ]
    : [];

  const ntpOffset = ntp.utcMs !== null ? clockOffset(ntp.utcMs, ntp.checkedAt ?? Date.now()) : null;
  const detailLunar = fromLunar ?? dateLunar;

  return (
    <div className="page-scroll ts-scroll">
      <div className="page-container ts-page">
        <div className="page-head">
          <div>
            <p>实时时钟、时间戳双向转换、农历时辰与 NTP 网络校时</p>
          </div>
          <div className="page-head__actions">
            {notice ? <span className="ts-notice"><Check size={12} />{notice}</span> : null}
            <button type="button" className="btn" onClick={useNow}>
              <Clock3 size={13} />
              填入当前
            </button>
          </div>
        </div>

        <div className="ts-layout">
          {/* 左列：固定数据（时钟 / NTP / 农历） */}
          <div className="ts-layout__fixed">
            <div className="ts-clocks">
              <section className="prop-card ts-clock">
                <div className="prop-card__head"><span>本地时间</span><span className="codec-count">系统时钟</span></div>
                <div className="ts-clock__body">
                  <div className="ts-clock__time">{formatClock(now)}</div>
                  <div className="ts-clock__date">{formatDateLabel(now)} · {localLunar.gzYear}{localLunar.zodiac}年</div>
                  <div className="ts-clock__meta">
                    <span>时间戳 {formatTimestamp(now, "ms")}</span>
                    <button type="button" className="btn btn--tiny" onClick={() => void copy(formatTimestamp(now, "ms"), "时间戳")}>
                      <Copy size={12} />复制
                    </button>
                  </div>
                </div>
              </section>

              <section className="prop-card ts-clock ts-clock--ntp">
                <div className="prop-card__head">
                  <span><Globe2 size={12} /> NTP 网络时间</span>
                  <button type="button" className="btn btn--tiny" disabled={ntp.loading} onClick={() => void refreshNtp()}>
                    <RefreshCw size={12} className={ntp.loading ? "ts-spin" : ""} />
                    {ntp.loading ? "查询中" : "刷新"}
                  </button>
                </div>
                <div className="ts-clock__body">
                  {ntpBase ? (
                    <>
                      <NtpDerivedClock baseUtcMs={ntpBase.utcMs} baseLocalMs={ntpBase.localMs} />
                      <div className="ts-clock__meta">
                        <span>UTC {ntp.utcMs} · {ntp.server}</span>
                        {ntpOffset !== null ? <span className="ts-offset">偏差 {formatOffset(ntpOffset)}</span> : null}
                      </div>
                    </>
                  ) : (
                    <div className="ts-clock__placeholder">
                      {ntp.error ? ntp.error : ntp.loading ? "正在向 NTP 服务器校时…" : "尚未获取网络时间"}
                    </div>
                  )}
                  {ntp.error && ntpBase ? <div className="codec-error">{ntp.error}</div> : null}
                </div>
              </section>
            </div>

            <div className="ts-ntp-bar">
              <label className="qr-field">
                <span>NTP 服务器</span>
                {hasJadeBridge() ? (
                  <button type="button" className="form-input ts-select ts-select--native"
                    onClick={(event) => void openServerMenu(event)}>
                    <span>{NTP_SERVERS.find((server) => server.value === workspace.ntpServer)?.label ?? "内置服务器"}</span>
                    <ChevronDown size={11} className="select__chevron" />
                  </button>
                ) : (
                  <select
                    className="form-input ts-select"
                    value={workspace.ntpServer}
                    onChange={(event) => patch({ ntpServer: event.target.value })}
                  >
                    {NTP_SERVERS.map((server) => (
                      <option key={server.value} value={server.value}>{server.label}</option>
                    ))}
                  </select>
                )}
              </label>
              <span className="ts-ntp-hint">网络时间不依赖本机时钟，可用于校准系统偏差</span>
            </div>

            {detailLunar ? (
              <section className="prop-card ts-detail">
                <div className="prop-card__head"><span>农历与时辰详情</span><span className="codec-count">参考 E-Start 时间戳工具</span></div>
                <div className="ts-detail__grid">
                  {([
                    ["农历", detailLunar.text],
                    ["干支纪年", detailLunar.gzYear + "年"],
                    ["生肖", detailLunar.zodiac],
                    ["时辰", detailLunar.shichen],
                    ["星座", detailLunar.constellation],
                    ["节日 / 节气", detailLunar.festival || detailLunar.term || "—"],
                  ] as Array<[string, string]>).map(([label, value]) => (
                    <div className="ts-detail__item" key={label}>
                      <span>{label}</span>
                      <strong>{value || "—"}</strong>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}
          </div>

          {/* 右列：可编辑数据（双向转换） */}
          <div className="ts-layout__editable">
            <div className="ts-grid">
              <section className="prop-card">
                <div className="prop-card__head">
                  <span>时间戳 → 日期</span>
                  {detected ? <span className="codec-count">自动识别：{detected === "s" ? "秒" : "毫秒"}</span> : null}
                </div>
                <div className="ts-form__body">
                  <div className="ts-input-row">
                    <input
                      className="form-input ts-input"
                      value={workspace.input}
                      onChange={(event) => patch({ input: event.target.value })}
                      placeholder="输入时间戳，如 1764162000 或 1764162000000"
                      spellCheck={false}
                    />
                  </div>
                  <div className="ts-field-row">
                    <span>单位</span>
                    <SegmentedControl
                      label="时间戳单位"
                      value={workspace.unit}
                      options={[
                        { value: "auto", label: "自动" },
                        { value: "s", label: "秒" },
                        { value: "ms", label: "毫秒" },
                      ]}
                      onChange={(unit) => patch({ unit })}
                    />
                  </div>
                  {resultRows.length ? (
                    <div className="ts-results">
                      {resultRows.map(([label, value]) => (
                        <div className="ts-result" key={label}>
                          <span className="ts-result__label">{label}</span>
                          <code className="ts-result__value">{value}</code>
                          <button type="button" className="btn btn--tiny" onClick={() => void copy(value, label)}>
                            <Copy size={12} />
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="qr-empty qr-empty--result">输入有效时间戳后显示转换结果</div>
                  )}
                  {fromLunar && fromParts ? (
                    <div className="ts-lunar">
                      <span>{fromParts.local.slice(0, 10)}</span>
                      <strong>{fromLunar.text}</strong>
                      <span>{fromLunar.gzYear}年 · 属{fromLunar.zodiac}</span>
                      <span>{fromLunar.shichen}</span>
                      {fromLunar.festival ? <span className="ts-badge">{fromLunar.festival}</span> : null}
                      {fromLunar.term ? <span className="ts-badge">{fromLunar.term}</span> : null}
                    </div>
                  ) : null}
                </div>
              </section>

              <section className="prop-card">
                <div className="prop-card__head"><span>日期 → 时间戳</span><span className="codec-count">本机时区</span></div>
                <div className="ts-form__body">
                  <div className="ts-input-row">
                    <DateTimePicker label="日期时间" value={dateInput} onChange={setDateInput} />
                  </div>
                  <div className="ts-field-row">
                    <span>小数位</span>
                    <SegmentedControl
                      label="秒小数位"
                      value={String(workspace.precision)}
                      options={[
                        { value: "0", label: "0" },
                        { value: "3", label: "3" },
                        { value: "6", label: "6" },
                      ]}
                      onChange={(value) => patch({ precision: Number(value) })}
                    />
                  </div>
                  {dateValue ? (
                    <div className="ts-results">
                      <div className="ts-result">
                        <span className="ts-result__label">时间戳（秒）</span>
                        <code className="ts-result__value">{formatTimestamp(dateValue, "s", workspace.precision)}</code>
                        <button type="button" className="btn btn--tiny" onClick={() => void copy(formatTimestamp(dateValue, "s", workspace.precision), "秒时间戳")}>
                          <Copy size={12} />
                        </button>
                      </div>
                      <div className="ts-result">
                        <span className="ts-result__label">时间戳（毫秒）</span>
                        <code className="ts-result__value">{formatTimestamp(dateValue, "ms")}</code>
                        <button type="button" className="btn btn--tiny" onClick={() => void copy(formatTimestamp(dateValue, "ms"), "毫秒时间戳")}>
                          <Copy size={12} />
                        </button>
                      </div>
                      <div className="ts-result">
                        <span className="ts-result__label">UTC</span>
                        <code className="ts-result__value">{dateParts(dateValue).utc}</code>
                        <button type="button" className="btn btn--tiny" onClick={() => void copy(dateParts(dateValue).iso, "ISO 时间")}>
                          <Copy size={12} />
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="codec-error">请输入有效的日期时间</div>
                  )}
                  {dateLunar ? (
                    <div className="ts-lunar">
                      <span>{dateInput.slice(0, 10)}</span>
                      <strong>{dateLunar.text}</strong>
                      <span>{dateLunar.gzYear}年 · 属{dateLunar.zodiac}</span>
                      <span>{dateLunar.shichen}</span>
                      {dateLunar.festival ? <span className="ts-badge">{dateLunar.festival}</span> : null}
                      {dateLunar.term ? <span className="ts-badge">{dateLunar.term}</span> : null}
                    </div>
                  ) : null}
                </div>
              </section>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
