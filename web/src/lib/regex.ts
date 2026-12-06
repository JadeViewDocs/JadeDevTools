/**
 * 正则调试核心逻辑。
 *
 * 保持纯函数、不依赖 DOM，方便直接拿 Node 跑用例。
 * 匹配行为严格按 JavaScript RegExp 语义：勾了 g/y 才枚举多个匹配。
 */

export const FLAG_ORDER = "gimsuy" as const;

export type RegexFlag = (typeof FLAG_ORDER)[number];

export interface RegexFlagInfo {
  flag: RegexFlag;
  short: string;
  hint: string;
}

export const REGEX_FLAGS: readonly RegexFlagInfo[] = [
  { flag: "g", short: "全局", hint: "全局：查找所有匹配（不勾选只返回第一个）" },
  { flag: "i", short: "忽略", hint: "忽略大小写" },
  { flag: "m", short: "多行", hint: "多行：^ 与 $ 匹配每行首尾" },
  { flag: "s", short: "点含换行", hint: "点号匹配换行符" },
  { flag: "u", short: "Unicode", hint: "Unicode 模式：按码点处理字符与量词" },
  { flag: "y", short: "粘性", hint: "粘性：只从上次匹配结束处继续" },
];

/** 编号捕获组 */
export interface CaptureGroup {
  index: number;
  value: string | undefined;
}

/** 命名捕获组 */
export interface NamedCapture {
  name: string;
  value: string | undefined;
}

export interface RegexMatch {
  index: number;
  value: string;
  groups: CaptureGroup[];
  named: NamedCapture[];
}

export interface MatchResult {
  matches: RegexMatch[];
  error: string | null;
  truncated: boolean;
  elapsedMs: number;
}

export type CodeLanguage = "javascript" | "python" | "csharp" | "go" | "rust";

export interface RegexPreset {
  id: string;
  label: string;
  pattern: string;
  flags: string;
  text: string;
  replacement: string;
  hint: string;
}

/** 超过这个数量就不再枚举，避免复杂表达式把界面卡住 */
export const MAX_MATCHES = 500;

/** 只过滤、去重、排序，非法字符直接丢掉，避免 UI 拼出非法 flags */
export function normalizeFlags(flags: string): string {
  const seen = new Set<string>();
  for (const ch of flags) {
    if (FLAG_ORDER.includes(ch as RegexFlag)) seen.add(ch);
  }
  return [...seen].sort((a, b) => FLAG_ORDER.indexOf(a as RegexFlag) - FLAG_ORDER.indexOf(b as RegexFlag)).join("");
}

export function toggleFlag(flags: string, flag: RegexFlag): string {
  const normalized = normalizeFlags(flags);
  return normalized.includes(flag)
    ? normalized.replace(flag, "")
    : normalizeFlags(normalized + flag);
}

/** 把浏览器英文错误翻译成能直接照着改的提示，并保留原文 */
export function describeRegexError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const body = raw.replace(/^Invalid regular expression:.*?:\s*/, "").replace(/\s*$/, "");
  const hints: Array<[RegExp, string]> = [
    [/Unterminated group/i, "分组没有闭合，检查是否缺少 )"],
    [/Unmatched '\)'|Unmatched \)/i, "多了一个 )，检查分组是否配对"],
    [/Nothing to repeat/i, "量词前面没有可重复的内容"],
    [/Invalid group/i, "分组写法不合法（例如 (?<name>...) 的命名格式）"],
    [/Invalid escape/i, "转义不合法，检查 \\ 后面的字符"],
    [/Unterminated character class/i, "字符类没有闭合，检查是否缺少 ]"],
    [/Lone quantifier brackets/i, "量词括号不完整"],
    [/Duplicate capture group name/i, "命名分组重名了"],
    [/Invalid flags/i, "标志位组合不合法"],
    [/out of order/i, "命名分组顺序或捕获编号不合法"],
  ];
  const hint = hints.find(([re]) => re.test(body))?.[1];
  return hint ? `${hint}（${body}）` : body || "正则表达式不合法";
}

export function compileRegex(pattern: string, flags: string): RegExp | string {
  try {
    return new RegExp(pattern, normalizeFlags(flags));
  } catch (error) {
    return describeRegexError(error);
  }
}

function advanceEmptyMatch(text: string, index: number): number {
  // 零宽匹配必须手动前移，且要按码点走，不能把 UTF-16 代理对劈开
  const char = text.codePointAt(index);
  return index + (char !== undefined && char > 0xffff ? 2 : 1);
}

function collectGroups(match: RegExpExecArray): { groups: CaptureGroup[]; named: NamedCapture[] } {
  const groups: CaptureGroup[] = [];
  for (let i = 1; i < match.length; i += 1) {
    groups.push({ index: i, value: match[i] });
  }
  // 命名组和编号组的值可能相同，不能按值反推名字，直接用 groups 对象
  const named: NamedCapture[] = Object.entries(match.groups ?? {}).map(([name, value]) => ({ name, value }));
  return { groups, named };
}

/** 实时匹配：返回完整匹配、范围、捕获组；空表达式返回空结果而不是错误 */
export function findMatches(pattern: string, flags: string, text: string, limit = MAX_MATCHES): MatchResult {
  const started = performance.now();
  if (!pattern) {
    return { matches: [], error: null, truncated: false, elapsedMs: 0 };
  }
  const compiled = compileRegex(pattern, flags);
  if (typeof compiled === "string") {
    return { matches: [], error: compiled, truncated: false, elapsedMs: 0 };
  }

  const matches: RegexMatch[] = [];
  let truncated = false;
  const iterate = compiled.global || compiled.sticky;

  const push = (match: RegExpExecArray): void => {
    const { groups, named } = collectGroups(match);
    matches.push({ index: match.index, value: match[0], groups, named });
  };

  if (iterate) {
    compiled.lastIndex = 0;
    // 每轮至少前进一个码点，所以循环次数有上限；limit 额外防止大文本卡顿
    const maxSteps = text.length + limit + 8;
    for (let step = 0; step < maxSteps; step += 1) {
      const match = compiled.exec(text);
      if (!match) break;
      push(match);
      if (matches.length >= limit) {
        truncated = true;
        break;
      }
      if (match[0] === "") {
        const next = advanceEmptyMatch(text, compiled.lastIndex);
        if (next > text.length) break;
        compiled.lastIndex = next;
      }
    }
  } else {
    const match = compiled.exec(text);
    if (match) push(match);
  }

  return {
    matches,
    error: null,
    truncated,
    elapsedMs: performance.now() - started,
  };
}

/** 替换预览：沿用原生 $& / $1 / $<name> 语法 */
export function replaceText(
  pattern: string,
  flags: string,
  text: string,
  replacement: string,
): { value: string; error: string | null } {
  if (!pattern) return { value: text, error: null };
  const compiled = compileRegex(pattern, flags);
  if (typeof compiled === "string") return { value: "", error: compiled };
  try {
    return { value: text.replace(compiled, replacement), error: null };
  } catch (error) {
    return { value: "", error: describeRegexError(error) };
  }
}

/** JS 字面量里的 / 要转义，但已经写成 \/ 的不能重复加反斜杠 */
function escapeJsSlash(pattern: string): string {
  let result = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "/" && pattern[i - 1] !== "\\") result += "\\";
    result += ch;
  }
  return result;
}

function pythonLiteral(pattern: string): string {
  if (!pattern.includes('"')) return `r"${pattern}"`;
  if (!pattern.includes("'")) return `r'${pattern}'`;
  // 两种引号都出现时退回普通字符串，JSON.stringify 已经把反斜杠和换行处理好了
  return JSON.stringify(pattern);
}

function csharpLiteral(pattern: string): string {
  return `@"${pattern.replace(/"/g, '""')}"`;
}

const PY_FLAGS: Array<[RegexFlag, string]> = [
  ["i", "re.IGNORECASE"],
  ["m", "re.MULTILINE"],
  ["s", "re.DOTALL"],
  ["u", "re.UNICODE"],
];

const CS_FLAGS: Array<[RegexFlag, string]> = [
  ["i", "RegexOptions.IgnoreCase"],
  ["m", "RegexOptions.Multiline"],
  ["s", "RegexOptions.Singleline"],
];

/** 内联标志：Python/C#/JS 之外的语言用 (?flags) 前缀 */
function inlineFlags(flags: string): string {
  const inline = [...normalizeFlags(flags)].filter((f) => f !== "g" && f !== "y").join("");
  return inline ? `(?${inline})` : "";
}

export const CODE_LANGUAGES: ReadonlyArray<{ id: CodeLanguage; label: string }> = [
  { id: "javascript", label: "JavaScript" },
  { id: "python", label: "Python" },
  { id: "csharp", label: "C#" },
  { id: "go", label: "Go" },
  { id: "rust", label: "Rust" },
];

/** 按目标语言生成可直接粘贴的代码；结构尽量短，只保留关键调用 */
export function generateCode(language: CodeLanguage, pattern: string, flags: string): string {
  const normalized = normalizeFlags(flags);
  const global = normalized.includes("g") || normalized.includes("y");

  switch (language) {
    case "javascript": {
      const literal = `/${escapeJsSlash(pattern)}/${normalized}`;
      return global
        ? `const re = ${literal};\n\nfor (const match of text.matchAll(re)) {\n  console.log(match[0], match.index, match.groups);\n}`
        : `const re = ${literal};\n\nconst match = re.exec(text);\nif (match) console.log(match[0], match.index, match.groups);`;
    }
    case "python": {
      const pyFlags = PY_FLAGS.filter(([flag]) => normalized.includes(flag))
        .map(([, name]) => name)
        .join(" | ");
      const args = pyFlags ? `, ${pyFlags}` : "";
      const method = global ? "finditer" : "search";
      return `import re\n\npattern = re.compile(${pythonLiteral(pattern)}${args})\nfor m in pattern.${method}(text):\n    print(m.group(0), m.start(), m.groupdict())`;
    }
    case "csharp": {
      const csFlags = CS_FLAGS.filter(([flag]) => normalized.includes(flag))
        .map(([, name]) => name)
        .join(" | ");
      const args = csFlags ? `, ${csFlags}` : "";
      return `using System.Text.RegularExpressions;\n\nvar re = new Regex(${csharpLiteral(pattern)}${args});\nforeach (Match m in re.Matches(text)) {\n    Console.WriteLine($"{m.Index}: {m.Value}");\n}`;
    }
    case "go": {
      const body = `${inlineFlags(normalized)}${pattern}`;
      // RE2 不支持反引号，遇到时改用解释字符串
      const literal = body.includes("`") ? JSON.stringify(body) : `\`${body}\``;
      return `package main\n\nimport (\n    "fmt"\n    "regexp"\n)\n\nfunc main() {\n    re := regexp.MustCompile(${literal})\n    for _, loc := range re.FindAllStringIndex(text, -1) {\n        fmt.Println(loc, text[loc[0]:loc[1]])\n    }\n}`;
    }
    case "rust": {
      const body = `${inlineFlags(normalized)}${pattern}`;
      const literal = body.includes('"') ? `r#"${body}"#` : `r"${body}"`;
      return `use regex::Regex;\n\nfn main() {\n    let re = Regex::new(${literal}).unwrap();\n    for caps in re.captures_iter(text) {\n        println!("{}", &caps[0]);\n    }\n}`;
    }
  }
}

export const REGEX_PRESETS: readonly RegexPreset[] = [
  {
    id: "email",
    label: "邮箱",
    pattern: "[\\w.+-]+@([\\w-]+\\.)+[a-zA-Z]{2,}",
    flags: "gi",
    text: "联系我：alice.dev@example.com 或者 bob+test@sub.example.cn。\n无效：not@an-email",
    replacement: "<$&>",
    hint: "匹配邮箱，并捕获最后一段域名",
  },
  {
    id: "url",
    label: "URL",
    pattern: "https?:\\/\\/([\\w-]+\\.)+[\\w-]+(\\/[^\\s]*)?",
    flags: "gi",
    text: "文档在 https://www.example.com/docs/intro?id=3\n备份 http://mirror.example.net",
    replacement: "[$&]",
    hint: "匹配 http/https 链接",
  },
  {
    id: "phone-cn",
    label: "手机号",
    pattern: "(?<area>1[3-9]\\d)(?<tail>\\d{8})",
    flags: "g",
    text: "张三 13812345678，李四 19900001111\n座机 010-12345678 不算",
    replacement: "$<area>****$<tail>",
    hint: "命名分组示例：把中间四位打码",
  },
  {
    id: "ipv4",
    label: "IPv4",
    pattern: "\\b(?:\\d{1,3}\\.){3}\\d{1,3}\\b",
    flags: "g",
    text: "网关 192.168.1.1，DNS 8.8.8.8\n非法 999.999.999.999 也会被文本匹配，需要额外校验",
    replacement: "[IP]",
    hint: "匹配点分十进制地址（不校验数值范围）",
  },
  {
    id: "date",
    label: "日期",
    pattern: "(?<y>\\d{4})-(?<m>0[1-9]|1[0-2])-(?<d>0[1-9]|[12]\\d|3[01])",
    flags: "g",
    text: "开始 2026-11-26，截止 2027-01-05。\n错误格式 26/11/2026。",
    replacement: "$<y>/$<m>/$<d>",
    hint: "命名分组提取年月日并改格式",
  },
  {
    id: "color",
    label: "颜色值",
    pattern: "#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})\\b",
    flags: "gi",
    text: "主色 #0a84ff，背景 #1e1e1e，简写 #fff。\n不是颜色 #xyzxyz。",
    replacement: "var($&)",
    hint: "匹配 3 位或 6 位十六进制颜色",
  },
  {
    id: "duplicate",
    label: "重复单词",
    pattern: "\\b(\\w+)\\s+\\1\\b",
    flags: "gi",
    text: "This is is a test.\nThe the result came came out.",
    replacement: "$1",
    hint: "反向引用：找出连续重复的单词",
  },
  {
    id: "log",
    label: "日志级别",
    pattern: "^(?<time>\\d{2}:\\d{2}:\\d{2})\\s+(?<level>ERROR|WARN|INFO)\\s+(?<msg>.*)$",
    flags: "gm",
    text: "10:12:01 INFO 服务已启动\n10:12:05 WARN 磁盘空间不足\n10:12:09 ERROR 连接超时",
    replacement: "[$<level>] $<msg> ($<time>)",
    hint: "多行模式 + 命名分组拆解日志行",
  },
];
