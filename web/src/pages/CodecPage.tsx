import { ArrowDownUp, Check, Copy, Eraser, Sparkles } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { SegmentedControl } from "../components/SegmentedControl";
import { copyToClipboard } from "../lib/clipboard";
import { CODECS, run, type Direction } from "../lib/codec";

export function CodecPage() {
  const [codecId, setCodecId] = useState(CODECS[0].id);
  const [direction, setDirection] = useState<Direction>("encode");
  const [input, setInput] = useState("");
  const [output, setOutput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const codec = useMemo(() => CODECS.find((item) => item.id === codecId) ?? CODECS[0], [codecId]);
  const bidirectional = codec.modes !== null;

  useEffect(() => {
    if (!input) {
      setOutput("");
      setError(null);
      return;
    }
    try {
      setOutput(run(codecId, direction, input));
      setError(null);
    } catch (err) {
      setOutput("");
      setError((err as Error).message || "转换失败");
    }
  }, [codecId, direction, input]);

  const switchCodec = (id: string) => {
    setCodecId(id);
    setDirection("encode");
  };

  const swap = () => {
    if (!output) return;
    setInput(output);
    if (bidirectional) setDirection((prev) => (prev === "encode" ? "decode" : "encode"));
  };

  const copy = async () => {
    if (!output) return;
    if (await copyToClipboard(output)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    }
  };

  const inputBytes = new TextEncoder().encode(input).length;
  const outputBytes = new TextEncoder().encode(output).length;

  return (
    <div className="page-scroll codec-scroll">
      <div className="page-container codec-page">
        <div className="page-head">
          <div>
            <p>{codec.hint} · 输入即时转换，Ctrl+Enter 交换结果</p>
          </div>
          <div className="page-head__actions">
            {codec.modes ? (
              <SegmentedControl
                label="转换方向"
                value={direction}
                options={codec.modes.map((label, index) => ({
                  value: (index === 0 ? "encode" : "decode") as Direction,
                  label,
                }))}
                onChange={(next) => setDirection(next)}
              />
            ) : null}
            <button type="button" className="btn" onClick={() => setInput(codec.sample)}>
              <Sparkles size={13} />
              示例
            </button>
          </div>
        </div>

        <div className="codec-tabs">
          {CODECS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`codec-tab${item.id === codecId ? " is-active" : ""}`}
              onClick={() => switchCodec(item.id)}
              title={item.hint}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="codec-grid">
          <section className="prop-card codec-panel">
            <div className="prop-card__head">
              <span>输入</span>
              <span className="codec-count">
                {input.length} 字符 · {inputBytes} 字节
              </span>
            </div>
            <textarea
              className="codec-text"
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault();
                  swap();
                }
              }}
              placeholder="在这里输入，或者点右上角「示例」"
              spellCheck={false}
            />
          </section>

          <div className="codec-actions">
            <button type="button" className="btn" onClick={swap} disabled={!output} title="把结果放回输入并反转方向">
              <ArrowDownUp size={13} />
              交换
            </button>
            <button type="button" className="btn" onClick={() => void copy()} disabled={!output} title="复制结果">
              {copied ? <Check size={13} /> : <Copy size={13} />}
              复制
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setInput("");
                setOutput("");
                setError(null);
              }}
              disabled={!input}
              title="清空输入和结果"
            >
              <Eraser size={13} />
              清空
            </button>
          </div>

          <section className="prop-card codec-panel">
            <div className="prop-card__head">
              <span>结果</span>
              <span className="codec-count">{error ? "—" : `${output.length} 字符 · ${outputBytes} 字节`}</span>
            </div>
            <textarea
              className="codec-text is-output"
              value={error ? "" : output}
              readOnly
              spellCheck={false}
              placeholder={error ? "" : "结果会实时出现在这里"}
            />
            {error ? <div className="codec-error">{error}</div> : null}
          </section>
        </div>
      </div>
    </div>
  );
}
