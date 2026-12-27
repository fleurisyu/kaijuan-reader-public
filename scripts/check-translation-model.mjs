// 本机已缓存翻译模型自检：不联网、不写盘、不用真实用户数据、不接进 npm test 默认套件。
// 用法：node scripts/check-translation-model.mjs
// 检查项：缓存完整性、禁止远程模型、两方向真实推理、分句与段落拼接、超长/空选段被拒。
import assert from "node:assert/strict";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cachedDirections, segments, translate } from "../translate.js";
import {
  MODEL_REQUEST_TIMEOUT_MS,
  createLocalModelEngine,
  normalizeRequest,
  planPieces,
  runTranslation,
} from "./translate-prototype.mjs";

const EN_QUOTE = "She carried the lantern to the harbor. The wind stopped, and a light still burned by the old bridge.";
const ZH_QUOTE = "他把书合上，窗外的雪落得很轻。";
const MULTI = EN_QUOTE + "\n\n" + "The lantern was small. She waited until dawn.";
const CACHE = fileURLToPath(new URL("../.models", import.meta.url));
const REVISIONS = new Map([
  ["en-zh", "4dc37afc6deb160f4c9048260d48019ee497658e"],
  ["zh-en", "8e3032ebeebbacda779fe95efa64c03b962f83f3"],
]);
const FILES = [
  "config.json",
  "generation_config.json",
  "tokenizer_config.json",
  "tokenizer.json",
  "onnx/encoder_model_quantized.onnx",
  "onnx/decoder_model_merged_quantized.onnx",
];
const REPEATED_HAN = /(\p{Script=Han}{1,6})\1{2,}/u;

// 任何外部网络请求都视为自检失败；本地文件读取不走 fetch。
const remoteAttempts = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (input) => {
  const url = String(typeof input === "string" ? input : input?.url ?? input);
  remoteAttempts.push(url);
  throw Error("自检禁止任何网络请求：" + url);
};

let failures = 0;
async function step(name, fn) {
  const start = Date.now();
  try {
    const detail = await fn();
    console.log("[OK] " + name + (detail ? " — " + detail : "") + " (" + (Date.now() - start) + " ms)");
  } catch (error) {
    failures += 1;
    console.error("[FAIL] " + name + " — " + String(error?.message || error));
  }
}

function assertTranslation(text, direction) {
  assert.equal(typeof text, "string");
  assert.ok(text.trim().length > 0, "译文为空");
  assert.ok(!REPEATED_HAN.test(text), "译文出现连续重复汉字");
  assert.ok(!/^\s*$/.test(text), "译文只有空白");
  if (direction === "en-zh") assert.ok(/\p{Script=Han}/u.test(text), "英译中未产出中文");
  if (direction === "zh-en") assert.ok(/[A-Za-z]/.test(text), "中译英未产出英文");
}

await step("缓存完整性：cachedDirections 与磁盘文件一致", () => {
  const cached = cachedDirections();
  assert.deepEqual(cached, { "en-zh": true, "zh-en": true });
  let total = 0;
  for (const [direction, revision] of REVISIONS) {
    const dir = join(CACHE, "onnx-community", "opus-mt-" + direction, revision);
    for (const file of FILES) {
      const path = join(dir, file);
      assert.ok(existsSync(path), direction + " 缺少 " + file);
      const size = statSync(path).size;
      assert.ok(size > 0, direction + " 的 " + file + " 为空");
      total += size;
    }
  }
  return "两方向 12 个文件齐全，共 " + Math.round(total / 1024 / 1024) + " MB";
});

const samples = {};
for (const [direction, quote] of [["en-zh", EN_QUOTE], ["zh-en", ZH_QUOTE]]) {
  await step("真实推理 " + direction, async () => {
    const start = Date.now();
    const result = await translate({ quote, direction });
    assertTranslation(result.translation, direction);
    samples[direction] = result.translation;
    return Math.round(result.translation.length) + " 字 / " + (Date.now() - start) + " ms / " + result.translation.slice(0, 80);
  });
}

await step("禁止远程模型加载/下载", async () => {
  const { env } = await import("@huggingface/transformers");
  assert.equal(env.allowRemoteModels, false, "env.allowRemoteModels 被设为 true");
  assert.equal(env.allowLocalModels, true);
  assert.deepEqual(remoteAttempts, [], "检测到外部网络请求");
  return "allowRemoteModels=false，网络请求 0 次";
});

await step("分句与段落拼接规则", async () => {
  const pieces = planPieces(MULTI, "en-zh");
  const expected = String(MULTI).trim().split(/[\r\n\f]+/)
    .flatMap((paragraph) => segments(paragraph, "en-zh").map((x) => x.trim()))
    .filter(Boolean);
  assert.deepEqual(pieces, expected, "分句与 translate.js 不一致");
  assert.ok(pieces.length >= 4);
  const joined = await runTranslation({
    quote: "甲句。乙句。", direction: "zh-en",
    engine: async ({ piece }) => "[译]" + piece,
  });
  assert.equal(joined.translation, "[译]甲句。 [译]乙句。", "中译英未按空格拼接");
  const noSpace = await runTranslation({
    quote: "First part. Second part.", direction: "en-zh",
    engine: async ({ piece }) => "[译]" + piece,
  });
  assert.ok(!noSpace.translation.includes("] ["), "英译中不应插入空格");
  return "分句 " + pieces.length + " 段，拼接规则一致";
});

await step("真实模型多段拼接", async () => {
  const result = await runTranslation({
    quote: MULTI, direction: "en-zh", engine: createLocalModelEngine(),
    timeoutMs: MODEL_REQUEST_TIMEOUT_MS,
  });
  assert.equal(result.pieces, planPieces(MULTI, "en-zh").length);
  assert.ok(result.translation.includes("\n\n"), "段落之间缺少空行");
  for (const paragraph of result.translation.split("\n\n")) assertTranslation(paragraph, "en-zh");
  return result.pieces + " 句，" + result.translation.length + " 字";
});

await step("超长与空选段被两层入口拒绝", async () => {
  assert.equal(normalizeRequest({ quote: "", direction: "en-zh" }).ok, false);
  assert.equal(normalizeRequest({ quote: "字".repeat(8193), direction: "en-zh" }).ok, false);
  assert.equal(normalizeRequest({ quote: "字".repeat(8192), direction: "en-zh" }).ok, true);
  assert.throws(() => translate({ quote: "", direction: "en-zh" }), /请选取/);
  assert.throws(() => translate({ quote: "x".repeat(8193), direction: "zh-en" }), /请选取/);
  const engine = createLocalModelEngine();
  await assert.rejects(() => engine({ piece: "", direction: "en-zh" }), /选段为空/);
  await assert.rejects(() => engine({ piece: "x", direction: "fr-zh" }), /英译中或中译英/);
  return "normalizeRequest / translate / engine 均拒绝";
});

await step("全程零网络请求、远程模型仍为关闭", async () => {
  const { env } = await import("@huggingface/transformers");
  assert.equal(env.allowRemoteModels, false);
  assert.deepEqual(remoteAttempts, [], "检测到外部网络请求");
  return "allowRemoteModels=false，网络请求 0 次";
});

globalThis.fetch = realFetch;
console.log(failures ? "自检未通过：" + failures + " 项失败" : "自检通过：本机模型可离线复用（不联网、不下载）");
if (failures) process.exitCode = 1;
