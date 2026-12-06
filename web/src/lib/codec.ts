/**
 * 编码转换的纯逻辑（不含 JSX），页面只负责交互。
 * 单独拆出来是为了能被 Node 直接跑测试。
 */

export type Direction = "encode" | "decode";

export interface CodecDef {
  id: string;
  label: string;
  hint: string;
  /** 双向工具的按钮文案；单向工具（JSON / 时间戳 / JWT）为 null */
  modes: [string, string] | null;
  sample: string;
}

export const CODECS: CodecDef[] = [
  {
    id: "base64",
    label: "Base64",
    hint: "UTF-8 文本 ⇄ Base64",
    modes: ["编码", "解码"],
    sample: "JadeDevTools 窗口探测",
  },
  {
    id: "url",
    label: "URL",
    hint: "URL 编解码（encodeURIComponent）",
    modes: ["编码", "解码"],
    sample: "搜索=窗口 探测&lang=中文",
  },
  {
    id: "json",
    label: "JSON",
    hint: "格式化 / 压缩",
    modes: ["格式化", "压缩"],
    sample: '{"name":"JadeDevTools","tools":["窗口探测","屏幕取色"],"ok":true}',
  },
  {
    id: "hex",
    label: "Hex",
    hint: "文本 ⇄ 十六进制字节",
    modes: ["编码", "解码"],
    sample: "Jade 中文",
  },
  {
    id: "timestamp",
    label: "时间戳",
    hint: "Unix 时间戳 ⇄ 日期，自动识别秒/毫秒",
    modes: null,
    sample: String(Math.floor(Date.now() / 1000)),
  },
  {
    id: "jwt",
    label: "JWT",
    hint: "解析 Header / Payload，不校验签名",
    modes: null,
    sample:
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkphZGUiLCJleHAiOjE5MDAwMDAwMDB9.signature",
  },
];

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: false });

function bytesToBinary(bytes: Uint8Array): string {
  let out = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    out += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return out;
}

function binaryToBytes(binary: string): Uint8Array {
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index) & 0xff;
  }
  return bytes;
}

export function base64Encode(text: string): string {
  return btoa(bytesToBinary(encoder.encode(text)));
}

export function base64Decode(text: string): string {
  const clean = text.replace(/\s+/g, "");
  try {
    return decoder.decode(binaryToBytes(atob(clean)));
  } catch {
    throw new Error("不是合法的 Base64 字符串");
  }
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0").toUpperCase())
    .join(" ");
}

export function hexToBytes(text: string): Uint8Array {
  const clean = text.replace(/0x/gi, "").replace(/[\s,]+/g, "");
  if (clean.length % 2 !== 0) throw new Error("十六进制长度必须是偶数");
  if (!/^[0-9a-f]*$/i.test(clean)) throw new Error("包含非十六进制字符");
  const bytes = new Uint8Array(clean.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(clean.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

const pad = (n: number) => String(n).padStart(2, "0");

export function formatLocal(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function relative(unixMs: number): string {
  const diff = unixMs - Date.now();
  const abs = Math.abs(diff);
  const units: [number, string][] = [
    [86400000, "天"],
    [3600000, "小时"],
    [60000, "分钟"],
    [1000, "秒"],
  ];
  for (const [size, name] of units) {
    if (abs >= size) {
      const value = Math.round(abs / size);
      return diff >= 0 ? `${value} ${name}后` : `${value} ${name}前`;
    }
  }
  return "就是现在";
}

export function transformTimestamp(input: string): string {
  const text = input.trim();
  if (!text) return "";
  if (/^-?\d+(\.\d+)?$/.test(text)) {
    // 12 位及以上按毫秒，否则按秒（覆盖 10 位秒级时间戳）
    const unixMs = text.replace("-", "").length >= 12 ? Number(text) : Number(text) * 1000;
    const date = new Date(unixMs);
    if (Number.isNaN(date.getTime())) throw new Error("时间戳超出可表示范围");
    return [
      `本地时间  ${formatLocal(date)}`,
      `UTC       ${date.toISOString()}`,
      `秒        ${Math.floor(unixMs / 1000)}`,
      `毫秒      ${Math.round(unixMs)}`,
      `相对      ${relative(unixMs)}`,
    ].join("\n");
  }
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) throw new Error("既不是时间戳，也解析不成日期");
  return [
    `秒        ${Math.floor(date.getTime() / 1000)}`,
    `毫秒      ${date.getTime()}`,
    `本地时间  ${formatLocal(date)}`,
    `UTC       ${date.toISOString()}`,
  ].join("\n");
}

function base64UrlDecode(part: string): string {
  const normalized = part.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  return base64Decode(padded);
}

export function transformJwt(input: string): string {
  const token = input.trim();
  if (!token) return "";
  const parts = token.split(".");
  if (parts.length < 2) throw new Error("JWT 至少要有 header.payload 两段");

  const decodePart = (part: string, name: string): Record<string, unknown> => {
    try {
      const parsed = JSON.parse(base64UrlDecode(part)) as unknown;
      if (!parsed || typeof parsed !== "object") throw new Error("not a json object");
      return parsed as Record<string, unknown>;
    } catch {
      throw new Error(`${name} 段解析失败，可能不是合法 JWT`);
    }
  };

  const header = decodePart(parts[0], "Header");
  const payload = decodePart(parts[1], "Payload");
  const lines = ["// Header", JSON.stringify(header, null, 2), "", "// Payload", JSON.stringify(payload, null, 2)];

  if (typeof payload.exp === "number") {
    lines.push("", `// exp  ${formatLocal(new Date(payload.exp * 1000))}（${relative(payload.exp * 1000)}）`);
  }
  if (typeof payload.iat === "number") {
    lines.push(`// iat  ${formatLocal(new Date(payload.iat * 1000))}（${relative(payload.iat * 1000)}）`);
  }
  lines.push("", "// 注意：只解码内容，不校验签名");
  return lines.join("\n");
}

/** 统一入口：出错一律 throw，页面负责显示 */
export function run(codecId: string, direction: Direction, input: string): string {
  switch (codecId) {
    case "base64":
      return direction === "encode" ? base64Encode(input) : base64Decode(input);
    case "url":
      try {
        return direction === "encode" ? encodeURIComponent(input) : decodeURIComponent(input);
      } catch {
        throw new Error("URL 编码不合法（% 后应为两位十六进制）");
      }
    case "json": {
      let parsed: unknown;
      try {
        parsed = JSON.parse(input);
      } catch (err) {
        throw new Error(`JSON 解析失败：${(err as Error).message}`);
      }
      return direction === "encode" ? JSON.stringify(parsed, null, 2) : JSON.stringify(parsed);
    }
    case "hex":
      return direction === "encode" ? bytesToHex(encoder.encode(input)) : decoder.decode(hexToBytes(input));
    case "timestamp":
      return transformTimestamp(input);
    case "jwt":
      return transformJwt(input);
    default:
      return input;
  }
}
