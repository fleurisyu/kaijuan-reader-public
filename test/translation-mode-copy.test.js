import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TRANSLATION_MODES,
  TRANSLATION_SIZE,
  gateCopy,
  modeCopy,
} from "../public/translation-consent.js";

test("在线翻译说明准确描述发送范围，不再承诺选段绝不外发", () => {
  assert.deepEqual(TRANSLATION_MODES, ["online", "local"]);
  const online = modeCopy("online");
  assert.equal(online.mode, "online");
  assert.match(online.scope, /《开卷》自己的翻译服务器/);
  assert.match(online.scope, /不发给任何第三方/);
  assert.match(online.scope, /不写入 AI 记录/);
  assert.match(online.scope, /不用于训练/);
  assert.match(online.scope, /无需下载语言包/);
  assert.doesNotMatch(online.scope, /不发送到外部服务|不发给外部翻译服务/);
  assert.match(online.choice, /本机模式不会在你没同意的情况下上传选段/);
});

test("本机翻译说明保留零外发与语言包体积，未知模式回退到本机", () => {
  const local = modeCopy("local");
  assert.equal(local.mode, "local");
  assert.match(local.scope, /完全不离开设备/);
  assert.match(local.scope, /253 MB/);
  assert.match(local.scope, /之后可离线使用/);
  assert.equal(modeCopy("unknown").mode, "local");
  assert.equal(modeCopy("unknown").scope, local.scope);
});

test("本机门槛弹窗仍说明作用范围，并明确不擅自上传选段", () => {
  const cold = gateCopy("en-zh", { ready: false, chars: 42 });
  assert.match(cold.scope, /42 字/);
  assert.match(cold.scope, /只在本机处理/);
  assert.match(cold.scope, /不会写入 AI 记录/);
  assert.match(cold.scope, /本机模式不会在你没同意的情况下上传选段/);
  const warm = gateCopy("zh-en", { ready: true, chars: 8 });
  assert.match(warm.scope, /本机模式不会在你没同意的情况下上传选段/);
});
