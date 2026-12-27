// 5.T 独立翻译服务「本地原型」：不申请云资源、不下载 253 MB 模型、不接第三方。
//
// 与 server.js 完全分离：只监听 127.0.0.1，独立端口，独立进程；主应用默认不启用。
// 复用 translate.js 的分句逻辑，模型推理用可注入的 engine；未注入时明确返回「原型未接模型」，
// 不会伪造译文，也不会自动改投任何外部服务。
//
// 隐私底线（对应已确认的 modeCopy 文案）：
// 1. 请求体只含选段与方向，不接收书名、账号、历史回答等字段；
// 2. 不写磁盘、不打印原文、不写 AI 记录、不用于训练，响应后即丢弃；
// 3. 任何情况下都不调用第三方接口，也不加载 .env / API Key。
import http from "node:http";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { segments, cachedDirections } from "../translate.js";
import { DIRECTIONS, TRANSLATION_LIMIT } from "../public/translation-consent.js";

export const TRANSLATE_ROUTE = "/translate";
export const HEALTH_ROUTE = "/health";
export const DEFAULT_RATE_MAX = 30;
export const DEFAULT_RATE_WINDOW_MS = 60_000;
export const REQUEST_TIMEOUT_MS = 45_000;
// 本机模型首次加载约需 10 秒，长选段还要逐句推理，给 --model 模式更宽松的超时。
export const MODEL_REQUEST_TIMEOUT_MS = 120_000;

const object = (value) => !!value && typeof value === "object" && !Array.isArray(value);
const plainError = (status, reason) => ({ status, data: { error: reason } });

// 只接受读者划选的文字与方向；其余字段一律不读、不转发、不落日志。
export function normalizeRequest(body) {
  if (!object(body)) return { ok: false, reason: "请求格式有误" };
  const quote = typeof body.quote === "string" ? body.quote.trim() : "";
  const direction = typeof body.direction === "string" ? body.direction : "";
  if (!DIRECTIONS[direction]) return { ok: false, reason: "请选择英译中或中译英" };
  if (!quote) return { ok: false, reason: "请先划选要翻译的文字" };
  const chars = [...quote].length;
  if (chars > TRANSLATION_LIMIT) return { ok: false, reason: "选段超过 " + TRANSLATION_LIMIT + " 字，请缩短后再译" };
  return { ok: true, quote, direction, chars, fields: Object.keys(body) };
}

// 本地原型的访问护栏：同源、JSON、频率；不含任何鉴权凭据（正式接入由云端身份层负责）。
export function serviceGuard({
  origin = "",
  contentType = "",
  allowedOrigin = "",
  now = () => Date.now(),
  recent = [],
  max = DEFAULT_RATE_MAX,
  windowMs = DEFAULT_RATE_WINDOW_MS,
} = {}) {
  if (contentType && !String(contentType).toLowerCase().startsWith("application/json"))
    return { ok: false, status: 415, reason: "请求格式有误" };
  if (origin && allowedOrigin && origin !== allowedOrigin)
    return { ok: false, status: 403, reason: "只允许《开卷》本机页面使用" };
  const at = now();
  const active = recent.filter((item) => at - item < windowMs);
  if (active.length >= max) return { ok: false, status: 429, reason: "请求频繁，请稍后重试", recent: active };
  return { ok: true, recent: [...active, at] };
}

// 与 translate.js 完全一致的分句/拼接规则，保证「在线」与「本机」两种方式的译文形状一致。
export function planPieces(quote, direction) {
  const pieces = [];
  for (const paragraph of String(quote).trim().split(/[\r\n\f]+/)) {
    for (const piece of segments(paragraph, direction)) {
      if (piece.trim()) pieces.push(piece.trim());
    }
  }
  return pieces;
}

export async function runTranslation({ quote, direction, engine, signal, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  if (typeof engine !== "function") throw Error("原型尚未接入翻译模型，未产生译文");
  const timer = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([timer, signal]) : timer;
  const paragraphs = [];
  for (const paragraph of String(quote).trim().split(/[\r\n\f]+/)) {
    const translated = [];
    for (const piece of segments(paragraph, direction)) {
      combined.throwIfAborted();
      const line = await engine({ piece: piece.trim(), direction, signal: combined });
      combined.throwIfAborted();
      if (typeof line !== "string" || !line.trim()) throw Error("翻译没有返回结果");
      translated.push(line.trim());
    }
    if (translated.length) paragraphs.push(translated.join(direction === "zh-en" ? " " : ""));
  }
  return { translation: paragraphs.join("\n\n"), direction, pieces: planPieces(quote, direction).length };
}

// 本机已缓存模型的加载器：只在第一次真正翻译时才 import transformers / translate.js。
// 明确锁死 env.allowRemoteModels，避免缓存缺失时被 translate.js 的 load() 重新打开联网下载。
async function defaultLocalLoader() {
  const { env } = await import("@huggingface/transformers");
  try {
    Object.defineProperty(env, "allowRemoteModels", {
      configurable: true,
      enumerable: true,
      get: () => false,
      set: () => {},
    });
    env.allowLocalModels = true;
  } catch {
    env.allowRemoteModels = false;
  }
  const { translate, cachedDirections } = await import("../translate.js");
  return { translate, cachedDirections, env };
}

function readableModelError(error) {
  const message = String(error?.message || error || "未知错误").trim().slice(0, 160);
  return "本机模型翻译失败：" + (message || "未知错误");
}

// 返回符合原型接口的 engine：({ piece, direction, signal }) => Promise<string>。
// loader 仅供自检/单测注入替身，不触发 482 MB 模型加载；生产路径用 defaultLocalLoader。
export function createLocalModelEngine({ loader = defaultLocalLoader } = {}) {
  let pending = null;
  const ready = () => {
    if (!pending) pending = Promise.resolve()
      .then(loader)
      .then((loaded) => {
        if (typeof loaded?.translate !== "function")
          throw Error("本机模型未能加载，请检查 .models/onnx-community 缓存");
        if (loaded.env && loaded.env.allowRemoteModels !== false)
          throw Error("已禁止加载远程模型，本机原型不会联网下载语言包");
        const cached = typeof loaded.cachedDirections === "function"
          ? loaded.cachedDirections() : null;
        if (cached && Object.keys(DIRECTIONS).some((key) => cached[key] !== true))
          throw Error("本机语言包不完整，已禁止联网下载语言包");
        return loaded;
      })
      .catch((error) => { pending = null; throw Error(readableModelError(error)); });
    return pending;
  };

  return async function localModelEngine({ piece, direction, signal } = {}) {
    signal?.throwIfAborted();
    if (!DIRECTIONS[direction]) throw Error("请选择英译中或中译英。");
    if (typeof piece !== "string" || !piece.trim()) throw Error("选段为空，无法翻译");
    const loaded = await ready();
    signal?.throwIfAborted();
    try {
      // 适配 translate.js 的 translate({ quote, direction }, signal) -> { translation }。
      const result = await loaded.translate({ quote: piece, direction }, signal);
      signal?.throwIfAborted();
      const text = typeof result?.translation === "string" ? result.translation.trim() : "";
      if (!text) throw Error("本机模型没有返回译文");
      return text;
    } catch (error) {
      if (error?.name === "AbortError" || error?.name === "TimeoutError") throw error;
      throw Error(readableModelError(error));
    }
  };
}

export function createTranslationBackend({
  engine = null,
  now = () => Date.now(),
  allowedOrigin = "",
  max = DEFAULT_RATE_MAX,
  windowMs = DEFAULT_RATE_WINDOW_MS,
  timeoutMs = REQUEST_TIMEOUT_MS,
} = {}) {
  let recent = [];
  // 只记数量，不记原文、不记译文、不记来源 IP。
  const stats = { requests: 0, accepted: 0, rejected: 0, characters: 0, pieces: 0, errors: 0 };
  let queue = Promise.resolve();
  const handle = async (route, method, { body = null, origin = "", contentType = "", allowedOrigin: allow = allowedOrigin } = {}) => {
    if (route === HEALTH_ROUTE && method === "GET")
      return { status: 200, data: { ok: true, mode: "online", modelReady: typeof engine === "function", host: "127.0.0.1" } };
    if (route !== TRANSLATE_ROUTE || method !== "POST") return plainError(404, "未知接口");
    const guard = serviceGuard({ origin, contentType, allowedOrigin: allow, now, recent, max, windowMs });
    recent = guard.recent || recent;
    if (!guard.ok) { stats.rejected += 1; return plainError(guard.status, guard.reason); }
    stats.requests += 1;
    const normalized = normalizeRequest(body);
    if (!normalized.ok) { stats.rejected += 1; return plainError(400, normalized.reason); }
    stats.accepted += 1;
    stats.characters += normalized.chars;
    // 模型一次只处理一个请求；失败不影响后续请求。
    const result = queue.then(() => runTranslation({
      quote: normalized.quote, direction: normalized.direction, engine, timeoutMs,
    }));
    queue = result.catch(() => {});
    try {
      const data = await result;
      stats.pieces += data.pieces;
      return { status: 200, data: { ...data, mode: "online" } };
    } catch (error) {
      stats.errors += 1;
      const aborted = String(error?.name) === "TimeoutError" || String(error?.name) === "AbortError";
      return plainError(aborted ? 504 : 503, aborted ? "翻译超时，请重试" : String(error?.message || "翻译暂不可用"));
    }
  };
  return { handle, stats, get recentCount() { return recent.length; } };
}

async function readJson(req, limit = 40_000) {
  let raw = "";
  req.setEncoding("utf8");
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > limit) throw Error("选段太长，请缩短");
  }
  try { return JSON.parse(raw); } catch { throw Error("请求格式有误"); }
}

export async function startTranslationService({
  host = "127.0.0.1",
  port = 0,
  engine = null,
  now = () => Date.now(),
  max = DEFAULT_RATE_MAX,
  timeoutMs = REQUEST_TIMEOUT_MS,
} = {}) {
  if (host !== "127.0.0.1" && host !== "localhost") throw Error("本地原型只允许监听 127.0.0.1");
  const server = http.createServer();
  const backend = createTranslationBackend({ engine, now, max, timeoutMs, allowedOrigin: "" });
  server.on("request", async (req, res) => {
    const route = new URL(req.url, "http://" + host).pathname;
    const origin = String(req.headers.origin || "");
    // 正式页面与原型同机不同端口，允许显式指定的本机来源；其他来源一律拒绝。
    const allowedOrigin = /^https?:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin) ? origin : "http://" + host + ":" + (port || 0);
    const write = (status, data) => {
      res.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
      res.end(JSON.stringify(data));
    };
    try {
      const body = req.method === "POST" ? await readJson(req) : null;
      const result = await backend.handle(route, req.method, {
        body, origin, contentType: String(req.headers["content-type"] || ""),
        allowedOrigin,
      });
      write(result.status, result.data);
    } catch (error) {
      write(400, { error: String(error?.message || "请求格式有误") });
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  const actual = server.address().port;
  return {
    host, port: actual, url: "http://" + host + ":" + actual, backend, server,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

// 独立命令行入口：默认只起空壳原型（未接模型返回 503），--model 才挂本机已缓存模型。
// 用法：node scripts/translate-prototype.mjs [--model] [--port 4318]
function isMain() {
  const entry = process.argv[1];
  return !!entry && resolve(entry) === fileURLToPath(import.meta.url);
}

async function main(argv) {
  const known = new Set(["--model", "--port", "--help"]);
  if (argv.some((arg) => arg.startsWith("--") && !known.has(arg)))
    throw Error("未知参数；可用：--model、--port <端口>、--help");
  if (argv.includes("--help")) {
    console.log("用法：node scripts/translate-prototype.mjs [--model] [--port <端口>]");
    console.log("  --model  接入 .models/onnx-community 下已缓存的本机模型（不联网下载）");
    console.log("  默认     未接模型的空壳原型，/translate 明确返回 503");
    return;
  }
  const useModel = argv.includes("--model");
  const portIndex = argv.indexOf("--port");
  const port = portIndex >= 0 ? Number(argv[portIndex + 1]) : 0;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error("端口必须是 0 至 65535 的整数");
  if (useModel) {
    const cached = cachedDirections();
    if (!cached["en-zh"] || !cached["zh-en"])
      throw Error("本机语言包不完整，已禁止联网下载；不启用 --model");
  }
  const service = await startTranslationService({
    engine: useModel ? createLocalModelEngine() : null,
    port,
    timeoutMs: useModel ? MODEL_REQUEST_TIMEOUT_MS : REQUEST_TIMEOUT_MS,
  });
  console.log("《开卷》本地翻译原型已启动：" + service.url);
  console.log("  模型：" + (useModel ? "本机已缓存 OPUS-MT（en-zh / zh-en，离线 CPU q8）" : "未接入（/translate 返回 503）"));
  console.log("  接口：GET " + HEALTH_ROUTE + " / POST " + TRANSLATE_ROUTE);
  console.log("  仅监听 127.0.0.1；不写盘、不打印原文、不调用第三方。Ctrl+C 结束。");
  let closing = false;
  const stop = async () => {
    if (closing) return;
    closing = true;
    await service.close();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

if (isMain()) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(String(error?.message || error));
    process.exitCode = 1;
  });
}
