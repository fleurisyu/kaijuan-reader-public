import http from "node:http";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve, dirname, extname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import prompt from "./assistant.json" with { type: "json" };
import { readAnswer, requestBody } from "./public/ai.js";
import { MODEL_SIZE, cachedDirections, translate } from "./translate.js";
const root = dirname(fileURLToPath(import.meta.url));
if (existsSync(resolve(root, ".env")))
  process.loadEnvFile(resolve(root, ".env"));
const startPort = Number(process.env.PORT) || 4317;
const files = resolve(root, "public");
const mime = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};
export async function explain(data, key, send = fetch, signal) {
  const { quote } = data ?? {};
  if (!key) throw Error("请先配置 DeepSeek API Key。");
  if (typeof quote !== "string" || !quote.trim() || quote.length > 4000)
    throw Error("请选取 1 至 4000 字。");
  // 只转发读者已确认的字段，首轮不带书名、前后文与历史回答。
  const payload = requestBody(data);
  if (payload.title) payload.title = payload.title.slice(0, 120);
  const request = {
    ...prompt,
    model: process.env.DEEPSEEK_MODEL || prompt.model,
    messages: [
      ...prompt.messages,
      {
        role: "user",
        content: JSON.stringify(payload),
      },
    ],
  };
  const timeout = AbortSignal.timeout(45000);
  const result = await send("https://api.deepseek.com/chat/completions", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request),
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
  });
  if (!result.ok)
    throw Error(
      {
        401: "密钥无效，请重新设置。",
        402: "DeepSeek 账户余额不足。",
        429: "请求频繁，请稍后重试。",
      }[result.status] || "伴读服务暂时不可用。",
    );
  const body = await result.json();
  const first = body?.choices?.[0];
  if (first?.finish_reason === "length")
    throw Error("讲解被截断，请缩小选段或分句提问。");
  let answer;
  try {
    answer = JSON.parse(first?.message?.content);
  } catch {}
  return { requestId: payload.requestId ?? "", ...readAnswer(answer) };
}
async function readJson(req) {
  let raw = "";
  req.setEncoding("utf8");
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 20000) {
      const error = Error("选段太长，请缩短。");
      error.status = 413;
      throw error;
    }
  }
  try {
    return JSON.parse(raw);
  } catch {
    const error = Error("请求格式有误。");
    error.status = 400;
    throw error;
  }
}
const localHosts = ["127.0.0.1", "localhost", "[::1]"];
function localAddresses(port) {
  return localHosts.map((host) => host + ":" + port);
}
function sameOrigin(req, port) {
  return (
    localHosts.some((host) => req.headers.origin === "http://" + host + ":" + port) &&
    req.headers["content-type"] === "application/json"
  );
}
async function serve(req, res, port) {
  const addresses = localAddresses(port);
  const url = new URL(req.url, "http://" + addresses[0]);
  const json = (code, obj) => {
    res.writeHead(code, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(obj));
  };
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (!addresses.includes(req.headers.host))
    return json(403, { error: "请使用本机地址打开开卷。" });
  if (url.pathname === "/api/status")
    return json(200, { requiresKey: true });
  if (url.pathname === "/api/translate/status" && req.method === "GET")
    return json(200, {
      size: MODEL_SIZE,
      ready: cachedDirections(),
    });
  if (
    req.method === "POST" &&
    ["/api/read", "/api/translate"].includes(url.pathname)
  ) {
    if (!sameOrigin(req, port)) return json(403, { error: "请求来源异常。" });
    let data;
    try {
      data = await readJson(req);
    } catch (e) {
      return json(e.status, { error: e.message });
    }
    if (url.pathname === "/api/translate") {
      const controller = new AbortController();
      res.once("close", () => controller.abort());
      try {
        return json(200, await translate(data ?? {}, controller.signal));
      } catch (e) {
        if (controller.signal.aborted) return;
        const message =
          e.code === "ERR_MODULE_NOT_FOUND"
            ? "翻译组件尚未安装，请在开卷目录运行 npm ci --ignore-scripts 后重启。"
            : "本地翻译暂时不可用。首次使用需联网下载语言包，请检查网络后重试。";
        return json(502, {
          error: e.message.startsWith("请选") ? e.message : message,
        });
      }
    }
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    try {
      return json(
        200,
        await explain(data, req.headers["x-reader-key"], fetch, controller.signal),
      );
    } catch (e) {
      if (controller.signal.aborted) return;
      if (e.name === "TimeoutError")
        return json(504, { error: "伴读等待超时，问题已保留。可稍后手动重试。" });
      return json(502, {
        error: /[\u4e00-\u9fff]/.test(e.message)
          ? e.message
          : "连接 DeepSeek 失败，请稍后重试。",
      });
    }
  }
  const file = resolve(
    files,
    "." + (url.pathname === "/" ? "/index.html" : url.pathname),
  );
  const type = mime[extname(file)];
  if (req.method !== "GET" || !file.startsWith(files + sep) || !type)
    return json(404, { error: "没有此页面" });
  const bytes = await readFile(file);
  res.writeHead(200, {
    "Content-Type": type + (type.startsWith("text") ? "; charset=utf-8" : ""),
    "Cache-Control": type === "image/png" ? "max-age=3600" : "no-cache",
  });
  res.end(bytes);
}
async function listenAvailable(server, startPort) {
  let port = startPort;
  for (;;) {
    try {
      await new Promise((resolve, reject) => {
        const onError = (error) => {
          server.off("listening", onListening);
          reject(error);
        };
        const onListening = () => {
          server.off("error", onError);
          resolve();
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(port, "127.0.0.1");
      });
      return port;
    } catch (error) {
      if (error.code !== "EADDRINUSE" || port >= 65535) throw error;
      port += 1;
    }
  }
}
if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = http.createServer((req, res) =>
    serve(req, res, server.address().port).catch(() => {
      res.writeHead(404);
      res.end();
    }),
  );
  listenAvailable(server, startPort)
    .then((port) => {
      const url = "http://127.0.0.1:" + port;
      console.log("开卷已启动：" + url);
      if (process.platform === "win32" && process.argv.includes("--open")) {
        spawn("explorer.exe", [url], {
          windowsHide: true,
          stdio: "ignore",
        }).unref();
      }
    })
    .catch((error) => {
      console.error("开卷启动失败：" + error.message);
      process.exit(1);
    });
}
