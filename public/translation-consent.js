// 本机翻译的语言包门槛：每个方向首次使用前，先说明体积与作用范围，
// 读者确认后才开始准备，避免在未告知的情况下联网下载。
export const TRANSLATION_SIZE = "253 MB";
export const TRANSLATION_LIMIT = 8192;
export const CONSENT_KEY = "kaijuan.translate.consent";
export const DIRECTIONS = { "en-zh": "英译中", "zh-en": "中译英" };
export const TRANSLATION_MODES = Object.freeze(["online", "local"]);

export function directionLabel(direction) {
  return DIRECTIONS[direction] ?? "翻译";
}

export function normalizeConsent(value) {
  const saved = value && typeof value === "object" ? value : {};
  return {
    "en-zh": saved["en-zh"] === true,
    "zh-en": saved["zh-en"] === true,
  };
}

export function readConsent(storage) {
  try {
    return normalizeConsent(JSON.parse(storage?.getItem?.(CONSENT_KEY) || "{}"));
  } catch {
    return normalizeConsent(null);
  }
}

export function hasConsent(storage, direction) {
  return !!DIRECTIONS[direction] && readConsent(storage)[direction];
}

export function grantConsent(storage, direction) {
  if (!DIRECTIONS[direction]) return normalizeConsent(null);
  const next = { ...readConsent(storage), [direction]: true };
  try {
    storage?.setItem?.(CONSENT_KEY, JSON.stringify(next));
  } catch {}
  return next;
}

// 两种翻译方式的隐私说明（产品承诺，措辞已由产品设计者确认）。
// 在线翻译的选段只发给我们自己的翻译服务器，不发第三方、不写入 AI 记录。
export function modeCopy(mode) {
  const online = mode === "online";
  return {
    mode: online ? "online" : "local",
    title: online ? "在线翻译" : "本机翻译",
    scope: online
      ? "你划选的这段文字会发送到《开卷》自己的翻译服务器完成翻译，不发给任何第三方，" +
        "不写入 AI 记录、不用于训练，翻译完即可丢弃；无需下载语言包。"
      : "文字只在你自己的设备上处理，完全不离开设备；首次使用需下载约 " +
        TRANSLATION_SIZE +
        " 语言包，之后可离线使用。",
    choice: "两种方式由你随时切换，本机模式不会在你没同意的情况下上传选段。",
  };
}

// ready 为 true 表示本机已缓存这个方向的语言包；未知时按“需要下载”说明，避免少报。
export function gateCopy(direction, { ready = false, chars = 0 } = {}) {
  const label = directionLabel(direction);
  const count = Math.max(0, Math.floor(Number(chars) || 0));
  return {
    title: ready
      ? "启用本机" + label + "语言包"
      : "首次使用" + label + "需要下载语言包",
    size: ready
      ? "本机已缓存该方向的语言包，约 " + TRANSLATION_SIZE + "。"
      : "需要下载约 " +
        TRANSLATION_SIZE +
        " 的语言包，完成后可离线使用，不必再次下载。",
    scope:
      "作用范围：只翻译你划选的这段文字（" +
      count +
      " 字）。译文显示在右页，只在本机处理，不发送到外部服务，也不会写入 AI 记录。" +
      "本机模式不会在你没同意的情况下上传选段。",
    primary: ready ? "开始翻译" : "下载并翻译",
    secondary: "暂不翻译",
  };
}
