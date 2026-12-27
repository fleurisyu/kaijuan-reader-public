// 阅读空间归属：访客空间、账号空间、首次认领、退出与切换账号的实际数据层规则。
//
// 背景：同步状态放在隔离库 kaijuan-sync 并已按账号隔离，但阅读资料原本统一存放在
// 主库 kaijuan，退出 A 登录 B 后同一份快照会被重新归属给 B。仅隐藏界面或清空书库
// 都不能解决，因此这里让「阅读资料的数据库名」本身随账号空间切换。
//
// 规则（SPACE_RULES 可被纯逻辑测试与界面文案共用）：
// 1. 访客空间固定为原有 kaijuan(v3)，永不删除、永不改名、永不自动归属任何账号。
// 2. 账号空间为独立库 kaijuan-space-<账号摘要>(v3 同构)，同一账号多设备同名。
// 3. 账号空间的归属写入隔离库 syncMeta，激活前校验；归属不符一律退回访客空间。
// 4. 首次认领必须由读者显式确认，且先生成完整备份；旧访客书库原样保留。
// 5. 退出登录只清凭据与激活空间，不删任何阅读库；切换账号换空间并重新加载页面。
import { GUEST_SCOPE, scopeFor } from "./sync-model.js";
import { sha256Hex } from "./sync-contract.js";

export const GUEST_DB = "kaijuan";
export const ACCOUNT_PREFIX = "kaijuan-space-";
// localStorage 只存「非机密的空间名」，不放凭据、不放阅读资料。
export const SPACE_FLAG = "kaijuan:reader:space";
export const OWNER_PREFIX = "kaijuan:space:owner:";
export const SPACE_RULES = Object.freeze({
  guest: "访客书库独立保留，不自动归属账号",
  account: "每个账号一份独立阅读库，同账号多设备共享",
  claim: "认领旧库需显式确认并先做完整备份",
  logout: "退出只清凭据与激活空间，不清空任何书库",
  switch: "切换账号切换到对应空间并重新载入页面",
});

const str = (value, max = 200) => (typeof value === "string" ? value.slice(0, max) : "");
const object = (value) => !!value && typeof value === "object" && !Array.isArray(value);

export function spaceNameFor(user) {
  const owner = str(user, 120);
  if (!owner || owner === GUEST_SCOPE || scopeFor(owner) === GUEST_SCOPE) return GUEST_DB;
  return ACCOUNT_PREFIX + sha256Hex("kaijuan:reading-space:" + owner).slice(0, 24);
}
export function isAccountSpace(name) {
  return typeof name === "string" && /^kaijuan-space-[a-f0-9]{24}$/.test(name);
}
export function isSpaceName(name) {
  return name === GUEST_DB || isAccountSpace(name);
}
export function ownerKey(name) {
  return isAccountSpace(name) ? OWNER_PREFIX + name : "";
}

// 持久化激活空间：只写非机密名字，读不到或非法时回到访客空间。
export function readActiveSpace(storage = null) {
  try {
    const value = storage?.getItem?.(SPACE_FLAG);
    return isSpaceName(value) ? value : GUEST_DB;
  } catch {
    return GUEST_DB;
  }
}
export function persistActiveSpace(name, storage = null) {
  const value = isSpaceName(name) ? name : GUEST_DB;
  try {
    if (value === GUEST_DB) storage?.removeItem?.(SPACE_FLAG);
    else storage?.setItem?.(SPACE_FLAG, value);
  } catch {}
  return value;
}
export function clearActiveSpace(storage = null) {
  try { storage?.removeItem?.(SPACE_FLAG); } catch {}
  return GUEST_DB;
}

// 纯逻辑：一次账号变化应该激活哪个空间、是否需要重载、是否可自动认领。
export function spaceDecision({ user = "", active = GUEST_DB, owner = "", claimed = false } = {}) {
  const target = spaceNameFor(user);
  const validActive = isSpaceName(active) ? active : GUEST_DB;
  if (!str(user, 120) || target === GUEST_DB)
    return { space: GUEST_DB, reload: validActive !== GUEST_DB, reason: "未登录，使用访客书库", claimRequired: false };
  // 已存在的账号空间必须归属当前账号；归属不明时不激活，避免读到别人的书库。
  if (isAccountSpace(target) && owner && owner !== scopeFor(user))
    return { space: GUEST_DB, reload: validActive !== GUEST_DB, reason: "书库归属与账号不符", claimRequired: false };
  return {
    space: target,
    reload: validActive !== target,
    reason: "",
    claimRequired: !claimed,
  };
}

// 启动顺序保证：app.js 在读取书库之前调用，确保界面显示的是当前账号实际书库。
// storeModule 由调用方注入，避免本模块在 Node 测试环境里触发 IndexedDB。
export function activatePersistedSpace({ storage = null, storeModule = null } = {}) {
  const name = readActiveSpace(storage);
  if (name !== GUEST_DB) storeModule?.setActiveSpace?.(name);
  return name;
}

// 显式认领：只产出「要复制哪些书」，不执行写入；访客库保持只读来源。
export function claimPlan({ user, books = [], decision = "keep" } = {}) {
  const owner = str(user, 120);
  const target = spaceNameFor(owner);
  if (decision !== "claim" || !owner || !isAccountSpace(target))
    return { decision: "keep", space: GUEST_DB, books: [], notice: SPACE_RULES.claim };
  const list = (Array.isArray(books) ? books : []).filter((book) => object(book) && str(book.id, 200));
  return {
    decision: "claim",
    space: target,
    books: list,
    notice: "已确认认领 " + list.length + " 本书；访客书库原样保留。",
  };
}

export function spaceSummary({ active = GUEST_DB, user = "", owner = "" } = {}) {
  const name = isSpaceName(active) ? active : GUEST_DB;
  return {
    active: name,
    guest: GUEST_DB,
    account: spaceNameFor(user),
    owner: isAccountSpace(name) ? owner : "",
    isGuest: name === GUEST_DB,
    rules: { ...SPACE_RULES },
  };
}
