import { Check, Copy, Eraser, Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { copyToClipboard } from "../lib/clipboard";
import {
  CODE_LANGUAGES,
  MAX_MATCHES,
  REGEX_FLAGS,
  REGEX_PRESETS,
  findMatches,
  generateCode,
  replaceText,
  toggleFlag,
  type CodeLanguage,
  type RegexFlag,
} from "../lib/regex";
import { regexWorkspaceStore } from "../lib/stores";

/** 高亮预览只渲染前一段，超长文本仍照常参与匹配 */
const HIGHLIGHT_LIMIT = 20000;

export function RegexPage() {
  const [workspace, setWorkspace] = useState(() => regexWorkspaceStore.get());
  const [activePreset, setActivePreset] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const copyTimer = useRef<number | undefined>(undefined);
  const latestWorkspace = useRef(workspace);
  latestWorkspace.current = workspace;

  // 输入防抖落盘：大段文本不需要每敲一个键都写 localStorage
  useEffect(() => {
    const timer = window.setTimeout(() => regexWorkspaceStore.set(workspace), 250);
    return () => window.clearTimeout(timer);
  }, [workspace]);

  // 输入后立刻切走页面时，防抖还没触发，卸载前补写一次，避免丢最后一次修改
  useEffect(() => () => {
    regexWorkspaceStore.set(latestWorkspace.current);
  }, []);

  useEffect(() => () => window.clearTimeout(copyTimer.current), []);

  const result = useMemo(
    () => findMatches(workspace.pattern, workspace.flags, workspace.text),
    [workspace.pattern, workspace.flags, workspace.text],
  );
  const replaced = useMemo(
    () => replaceText(workspace.pattern, workspace.flags, workspace.text, workspace.replacement),
    [workspace.pattern, workspace.flags, workspace.text, workspace.replacement],
  );
  const code = useMemo(
    () => workspace.pattern
      ? generateCode(workspace.language, workspace.pattern, workspace.flags)
      : "// 输入正则表达式后生成代码",
    [workspace.language, workspace.pattern, workspace.flags],
  );

  const patch = (next: Partial<typeof workspace>) => {
    setActivePreset(null);
    setWorkspace((prev) => ({ ...prev, ...next }));
  };

  const copy = async (key: string, value: string) => {
    if (!value) return;
    if (await copyToClipboard(value)) {
      setCopied(key);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(null), 1200);
    }
  };

  const highlight = useMemo<ReactNode[]>(() => {
    const source = workspace.text.slice(0, HIGHLIGHT_LIMIT);
    if (!source || result.error) return [];
    const nodes: ReactNode[] = [];
    let cursor = 0;
    let count = 0;
    for (const match of result.matches) {
      if (match.index < cursor || match.index >= source.length) continue;
      if (match.index > cursor) {
        nodes.push(<span key={`plain-${count}`}>{source.slice(cursor, match.index)}</span>);
      }
      nodes.push(
        <mark key={`hit-${count}`} className="regex-hit" title={`第 ${count + 1} 个匹配`}>
          {match.value || "\u200b"}
        </mark>,
      );
      cursor = Math.min(source.length, match.index + Math.max(match.value.length, 1));
      count += 1;
    }
    if (cursor < source.length) nodes.push(<span key="tail">{source.slice(cursor)}</span>);
    return nodes;
  }, [workspace.text, result]);

  const applyPreset = (id: string) => {
    const preset = REGEX_PRESETS.find((item) => item.id === id);
    if (!preset) return;
    setActivePreset(id);
    setWorkspace((prev) => ({
      ...prev,
      pattern: preset.pattern,
      flags: preset.flags,
      text: preset.text,
      replacement: preset.replacement,
    }));
  };

  const clear = () => {
    setActivePreset(null);
    setWorkspace((prev) => ({
      ...prev,
      pattern: "",
      flags: "g",
      text: "",
      replacement: "",
    }));
  };

  const matchCount = result.matches.length;
  const hasPattern = workspace.pattern.length > 0;
  const statusText = !hasPattern
    ? "等待输入"
    : result.error
      ? "表达式错误"
      : `${matchCount} 个匹配 · ${result.elapsedMs.toFixed(2)} ms`;

  return (
    <div className="page-scroll regex-scroll">
      <div className="page-container regex-page">
        <div className="page-head">
          <div>
            <p>实时匹配、捕获组、替换预览与代码生成 · 修改即时生效</p>
          </div>
          <div className="page-head__actions">
            <button type="button" className="btn" onClick={clear} disabled={!workspace.pattern && !workspace.text}>
              <Eraser size={13} />
              清空
            </button>
          </div>
        </div>

        <div className="regex-presets">
          <span className="regex-presets__label">
            <Sparkles size={13} />
            示例
          </span>
          {REGEX_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className={`codec-tab${activePreset === preset.id ? " is-active" : ""}`}
              title={preset.hint}
              onClick={() => applyPreset(preset.id)}
            >
              {preset.label}
            </button>
          ))}
        </div>

        <section className="prop-card regex-pattern-card">
          <div className="prop-card__head">
            <span>表达式</span>
            <span className={`regex-status${result.error ? " is-error" : ""}`}>{statusText}</span>
          </div>
          <div className="regex-pattern-row">
            <span className="regex-delim">/</span>
            <input
              className="form-input regex-pattern-input"
              value={workspace.pattern}
              onChange={(event) => patch({ pattern: event.target.value })}
              placeholder="例如：(\w+)@(\w+\.\w+)"
              spellCheck={false}
              autoComplete="off"
            />
            <span className="regex-delim mono">/{workspace.flags}</span>
            <button
              type="button"
              className="btn regex-copy-pattern"
              onClick={() => void copy("pattern", `/${workspace.pattern}/${workspace.flags}`)}
              disabled={!hasPattern}
              title="复制完整表达式"
            >
              {copied === "pattern" ? <Check size={13} /> : <Copy size={13} />}
            </button>
          </div>
          <div className="regex-flags" role="group" aria-label="正则标志位">
            {REGEX_FLAGS.map(({ flag, short, hint }) => {
              const active = workspace.flags.includes(flag);
              return (
                <button
                  key={flag}
                  type="button"
                  className={`flag-pill regex-flag${active ? " is-on" : ""}`}
                  aria-pressed={active}
                  title={hint}
                  onClick={() => patch({ flags: toggleFlag(workspace.flags, flag as RegexFlag) })}
                >
                  <span className="regex-flag__char">{flag}</span>
                  <span className="flag-pill__val">{short}</span>
                </button>
              );
            })}
          </div>
          {result.error ? <div className="codec-error">{result.error}</div> : null}
        </section>

        <div className="regex-grid">
          <section className="prop-card regex-panel">
            <div className="prop-card__head">
              <span>测试文本</span>
              <span className="codec-count">
                {workspace.text.length} 字符 · {new TextEncoder().encode(workspace.text).length} 字节
              </span>
            </div>
            <textarea
              className="codec-text regex-text"
              value={workspace.text}
              onChange={(event) => patch({ text: event.target.value })}
              placeholder="在这里粘贴要测试的文本"
              spellCheck={false}
            />
          </section>

          <section className="prop-card regex-panel">
            <div className="prop-card__head">
              <span>匹配结果</span>
              <span className="codec-count">
                {matchCount}
                {result.truncated ? `+（上限 ${MAX_MATCHES}）` : ""}
              </span>
            </div>
            <div className="regex-match-list">
              {!hasPattern ? (
                <div className="regex-empty">输入表达式后，匹配结果会显示在这里</div>
              ) : !result.matches.length ? (
                <div className="regex-empty">没有匹配</div>
              ) : (
                result.matches.map((match, index) => (
                  <div className="regex-match" key={`${match.index}-${index}`}>
                    <div className="regex-match__head">
                      <span className="regex-match__no">#{index + 1}</span>
                      <code className="regex-match__value">{match.value || "(空匹配)"}</code>
                      <span className="regex-match__range mono">
                        {match.index}–{match.index + match.value.length}
                      </span>
                    </div>
                    {match.groups.length || match.named.length ? (
                      <div className="regex-match__groups">
                        {match.named.map((group) => (
                          <span className="regex-group regex-group--named" key={`n-${group.name}`}>
                            <b>&lt;{group.name}&gt;</b> {group.value === undefined ? "未参与" : group.value || "空"}
                          </span>
                        ))}
                        {match.groups.map((group) => (
                          <span className="regex-group" key={`g-${group.index}`}>
                            <b>${group.index}</b> {group.value === undefined ? "未参与" : group.value || "空"}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ))
              )}
            </div>
          </section>
        </div>

        <section className="prop-card regex-preview">
          <div className="prop-card__head">
            <span>匹配高亮</span>
            <span className="codec-count">
              {workspace.text.length > HIGHLIGHT_LIMIT ? `仅预览前 ${HIGHLIGHT_LIMIT} 字符` : "按位置标出所有匹配"}
            </span>
          </div>
          <div className="regex-highlight">
            {highlight.length ? highlight : (
              <span className="regex-empty">高亮预览会显示在这里</span>
            )}
          </div>
        </section>

        <div className="regex-grid regex-grid--replace">
          <section className="prop-card regex-panel">
            <div className="prop-card__head">
              <span>替换模板</span>
              <span className="codec-count">$&amp; / $1 / $&lt;name&gt;</span>
            </div>
            <input
              className="form-input regex-replacement"
              value={workspace.replacement}
              onChange={(event) => patch({ replacement: event.target.value })}
              placeholder="例如：[$1] 或 $<name>"
              spellCheck={false}
            />
            <div className="hint-row regex-replacement-hint">
              使用 JavaScript 替换语法；不会影响上面的测试文本。
            </div>
          </section>

          <section className="prop-card regex-panel">
            <div className="prop-card__head">
              <span>替换结果</span>
              <button
                type="button"
                className="btn btn--tiny"
                onClick={() => void copy("replacement", replaced.value)}
                disabled={!replaced.value}
              >
                {copied === "replacement" ? <Check size={12} /> : <Copy size={12} />}
                复制
              </button>
            </div>
            <pre className="regex-replace-output">
              {replaced.error ? replaced.error : replaced.value || "结果会实时出现在这里"}
            </pre>
          </section>
        </div>

        <section className="prop-card regex-code-card">
          <div className="prop-card__head">
            <span>代码生成</span>
            <div className="regex-code-actions">
              <div className="regex-langs" role="group" aria-label="代码语言">
                {CODE_LANGUAGES.map((lang) => (
                  <button
                    key={lang.id}
                    type="button"
                    className={`codec-tab${workspace.language === lang.id ? " is-active" : ""}`}
                    onClick={() => setWorkspace((prev) => ({ ...prev, language: lang.id as CodeLanguage }))}
                  >
                    {lang.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="btn btn--tiny"
                onClick={() => void copy("code", code)}
                disabled={!hasPattern}
              >
                {copied === "code" ? <Check size={12} /> : <Copy size={12} />}
                复制
              </button>
            </div>
          </div>
          <pre className="regex-code-block mono">{code}</pre>
        </section>
      </div>
    </div>
  );
}
