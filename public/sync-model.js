// 第五阶段本地数据模型与同步机制：只描述结构、版本与「待发队列」的纯逻辑。
// 不接触网络、界面、现有 v1–v3 仓，也不读写用户真实书库。
// v4 的升级函数接收一个符合 IndexedDB 接口的对象，便于用假对象做回归测试。
import {
  SYNC_SCHEMA,
  ENTITIES,
  OPS,
  changeKey,
  normalizeChange,
  recordKey,
  scopedKey,
  sha256Hex,
  syncState,
  STATE_LABELS,
} from "./sync-contract.js";

export const DB_NAME = "kaijuan";
export const DB_VERSION = 4;
export const GUEST_SCOPE = "guest";
export const QUEUE_STATES = Object.freeze(["pending", "sending", "failed", "applied"]);
export const SESSION_PREFIX = "kaijuan:session";

// v4 只新增仓与索引；shelf / texts / marks / backups / notebooks / copies 原样保留。
export const V4_STORES = Object.freeze({
  syncQueue: { keyPath: "key", indexes: ["scope", "state"] },
  syncRevs: { keyPath: "key", indexes: ["scope"] },
  syncTombstones: { keyPath: "key", indexes: ["scope"] },
  syncConflicts: { keyPath: "key", indexes: ["scope"] },
  syncMeta: { keyPath: "key", indexes: ["scope"] },
  syncTrash: { keyPath: "key", indexes: ["scope"] },
});

const str = (value, max = 200) =>
  typeof value === "string" ? value.slice(0, max) : "";
const int = (value, fallback = 0) =>
  Number.isSafeInteger(value) && value >= 0 ? value : fallback;
const object = (value) =>
  !!value && typeof value === "object" && !Array.isArray(value);

// 账号空间：空身份一律落在独立访客空间，不会自动归属第一个登录账号。
export function scopeFor(user) {
  return str(user, 120) || GUEST_SCOPE;
}
export function isGuestScope(scope) {
  return scopeFor(scope) === GUEST_SCOPE;
}
export function spaceKey(scope, ...parts) {
  return scopedKey(scopeFor(scope), ...parts);
}
export function sessionKey(...parts) {
  return [SESSION_PREFIX, ...parts.map((part) => str(part, 160))].join(":");
}

// 幂等升级描述：重复调用或对已是 v4 的库调用都不产生动作，也从不删改旧仓。
export function v4UpgradePlan(oldVersion = 0) {
  if (!Number.isInteger(oldVersion) || oldVersion < 0 || oldVersion >= DB_VERSION)
    return [];
  return Object.entries(V4_STORES).map(([name, spec]) => ({
    name,
    keyPath: spec.keyPath,
    indexes: [...spec.indexes],
  }));
}

// 供 store.js 日后调用；此处不导入也不修改 store.js，避免触碰真实书库。
export function applyV4Upgrade(db, oldVersion = 0) {
  const created = [];
  for (const item of v4UpgradePlan(oldVersion)) {
    if (db.objectStoreNames.contains(item.name)) continue;
    const store = db.createObjectStore(item.name, { keyPath: item.keyPath });
    for (const index of item.indexes) store.createIndex(index, index);
    created.push(item.name);
  }
  return created;
}

// 设备逻辑时钟：只用单调 rev 排序，墙上时间 at 仅供展示，不参与胜负判断。
export function readClock(meta) {
  return {
    rev: int(meta?.rev, 0),
    device: str(meta?.device, 120),
    seq: int(meta?.seq, 0),
  };
}
export function tickClock(clock, observedRev = 0) {
  const base = Math.max(int(clock?.rev, 0), int(observedRev, 0));
  return { ...readClock(clock), rev: base + 1 };
}

// 本机写入成功后生成一条「变更小纸条」。ID 不含账号，账号隔离交给 changeKey 与 recordKey。
export function localChange({
  user,
  device,
  entity,
  entityId,
  op = "put",
  payload = null,
  clock = {},
  baseRev = 0,
  at = 0,
} = {}) {
  const owner = str(user, 120);
  const dev = str(device, 120);
  const kind = str(entity, 24);
  const key = str(entityId, 200);
  const action = OPS.includes(op) ? op : "put";
  if (!owner || !dev || !key || !ENTITIES.includes(kind)) return null;
  const next = tickClock(clock, baseRev);
  const base = Math.max(0, Math.min(int(baseRev, 0), next.rev - 1));
  const change = normalizeChange({
    // 同一设备同一逻辑版本若被误用两次，实体与 ID 仍参与去重，避免不同记录互相吞并。
    id: ["ch", dev.slice(0, 24), String(next.rev), kind, sha256Hex(key).slice(0, 12)].join("-"),
    user: owner,
    device: dev,
    entity: kind,
    entityId: key,
    op: action,
    rev: next.rev,
    baseRev: base,
    seq: 0,
    at: int(at, 0),
    payload: action === "delete" ? null : object(payload) ? payload : null,
  });
  if (!change) return null;
  return { change, clock: { ...next } };
}

export function queueEntry(change, { attempts = 0, state = "pending", at = 0, nextAt = 0 } = {}) {
  const item = normalizeChange(change);
  if (!item) return null;
  return {
    key: changeKey(item),
    scope: item.user,
    change: item,
    attempts: int(attempts, 0),
    state: QUEUE_STATES.includes(state) ? state : "pending",
    at: int(at, 0),
    nextAt: int(nextAt, 0),
    schema: SYNC_SCHEMA,
  };
}

export function normalizeQueueEntry(value) {
  if (!object(value)) return null;
  const item = normalizeChange(value.change);
  if (!item) return null;
  const key = str(value.key, 400);
  const scope = str(value.scope, 120);
  // 队列条目的键、账号与变更三者必须自洽，防止跨账号串写。
  if (!key || key !== changeKey(item) || scope !== item.user) return null;
  return {
    key,
    scope,
    change: item,
    attempts: int(value.attempts, 0),
    state: QUEUE_STATES.includes(value.state) ? value.state : "pending",
    at: int(value.at, 0),
    nextAt: int(value.nextAt, 0),
    schema: int(value.schema, SYNC_SCHEMA),
  };
}

// 跨批次重试：applied 是服务端已确认的变更键；同一批次内按 changeKey 去重。
export function planPush({
  entries = [],
  applied = [],
  scope = "",
  now = 0,
  limit = 50,
  maxAttempts = 8,
} = {}) {
  const appliedKeys = applied instanceof Set ? applied : new Set(
    (Array.isArray(applied) ? applied : []).map((item) => str(item, 400)),
  );
  const owner = str(scope, 120);
  // 未登录或仍是访客空间时一律禁止发送：队列可能残留其他账号的待发数据，
  // 不能以「不指定账号＝全部账号」的语义把它们一起推上云。
  if (!owner || owner === GUEST_SCOPE) {
    return {
      send: [],
      hold: [],
      expired: [],
      rejected: (Array.isArray(entries) ? entries : []).map((entry) => ({
        entry: entry ?? null,
        reason: "缺少有效账号，禁止发送",
      })),
      blocked: true,
      reason: "缺少有效账号，禁止发送",
    };
  }
  const seen = new Set();
  const send = [];
  const hold = [];
  const expired = [];
  const rejected = [];
  for (const raw of entries) {
    const entry = normalizeQueueEntry(raw);
    if (!entry) {
      rejected.push({ entry: raw ?? null, reason: "队列条目不合法" });
      continue;
    }
    if (entry.scope !== owner) {
      rejected.push({ entry, reason: "队列条目不属于当前账号" });
      continue;
    }
    if (appliedKeys.has(entry.key) || seen.has(entry.key) || entry.state === "applied") {
      continue;
    }
    seen.add(entry.key);
    if (entry.attempts >= maxAttempts) {
      expired.push(entry);
      continue;
    }
    if (entry.nextAt > now) {
      hold.push(entry);
      continue;
    }
    send.push(entry);
  }
  // 逻辑版本优先，其次变更 ID；设备时钟不一致不影响顺序。
  const order = (a, b) =>
    a.change.rev - b.change.rev || a.key.localeCompare(b.key);
  send.sort(order);
  hold.sort(order);
  return { send: send.slice(0, limit), hold, expired, rejected };
}

// 失败重试保留同一条变更与 rev，只推进尝试次数与退避时间。
export function retryEntry(entry, { now = 0, backoffMs = 2000 } = {}) {
  const item = normalizeQueueEntry(entry);
  if (!item) return null;
  const attempts = item.attempts + 1;
  return {
    ...item,
    attempts,
    state: "failed",
    nextAt: int(now, 0) + int(backoffMs, 0) * 2 ** Math.min(attempts - 1, 6),
  };
}

// 服务端确认后出队；未确认的条目留在队列里等下一批重试。
export function planAck({ entries = [], applied = [] } = {}) {
  const appliedKeys = applied instanceof Set ? applied : new Set(
    (Array.isArray(applied) ? applied : []).map((item) => str(item, 400)),
  );
  const remove = [];
  const keep = [];
  for (const raw of entries) {
    const entry = normalizeQueueEntry(raw);
    if (!entry) continue;
    if (appliedKeys.has(entry.key)) remove.push(entry.key);
    else keep.push(entry);
  }
  return { remove, keep };
}

// 增量拉取游标只认服务端单调序号，迟到批次不会把游标倒退。
export function nextCursor(current = 0, changes = []) {
  let cursor = int(current, 0);
  for (const raw of changes) {
    const item = normalizeChange(raw);
    if (item && item.seq > cursor) cursor = item.seq;
  }
  return cursor;
}

// 删除语义：仅删本机下载不产生任何同步变更；回收站与彻底删除都传播 delete。
export function planDelete({
  user,
  device,
  entity,
  entityId,
  mode = "local-download",
  payload = null,
  clock = {},
  at = 0,
} = {}) {
  const owner = str(user, 120);
  const kind = str(entity, 24);
  const key = str(entityId, 200);
  if (!["trash", "local-download", "everywhere"].includes(mode)) return null;
  if (!owner || !ENTITIES.includes(kind) || !key) return null;
  const record = recordKey(owner, kind, key);
  if (mode === "local-download") {
    return {
      scope: owner,
      key: record,
      change: null,
      clock: readClock(clock),
      trashEntry: null,
      propagates: false,
      removesLocalText: kind === "text",
    };
  }
  const made = localChange({
    user: owner,
    device,
    entity: kind,
    entityId: key,
    op: "delete",
    clock,
    // 删除基于当前本机已知版本；payload.rev 有显式依据时优先，
    // 否则用逻辑时钟，避免把「基于 rev 0 的删除」误当成最新版本发出的删除。
    baseRev: int(payload?.rev, int(clock?.rev, 0)),
    at,
  });
  if (!made) return null;
  const trashEntry =
    mode === "trash" && object(payload)
      ? {
          key: scopedKey(owner, "trash", kind, key, String(made.change.rev)),
          scope: owner,
          entity: kind,
          entityId: key,
          rev: made.change.rev,
          at: int(at, 0),
          payload,
        }
      : null;
  return {
    scope: owner,
    key: record,
    change: made.change,
    clock: made.clock,
    trashEntry,
    propagates: true,
    removesLocalText: true,
  };
}

// 从回收站恢复必须显式指向当前墓碑版本，迟到旧设备不能靠较晚时钟复活。
export function restoreFromTrash({ entry, user, device, clock = {}, tombRev = 0, at = 0 } = {}) {
  const rev = int(tombRev, 0);
  if (!object(entry) || !object(entry.payload) || rev < 1) return null;
  const owner = str(user, 120);
  if (entry.scope !== owner) return null;
  const made = localChange({
    user: owner,
    device,
    entity: entry.entity,
    entityId: entry.entityId,
    op: "restore",
    payload: entry.payload,
    clock,
    baseRev: rev,
    at,
  });
  if (!made) return null;
  return { change: made.change, clock: made.clock, trashKey: str(entry.key, 400) };
}

const PRIVATE_FIELDS = new Set([
  "apikey", "key", "token", "password", "secret", "credential", "jwt", "authorization",
]);
export function stripSecrets(value) {
  if (Array.isArray(value)) return value.map(stripSecrets);
  if (!object(value)) return value;
  const clean = {};
  for (const [name, item] of Object.entries(value)) {
    if (PRIVATE_FIELDS.has(name.toLowerCase())) continue;
    clean[name] = stripSecrets(item);
  }
  return clean;
}

// 完整数据导出清单：含记录、墓碑、冲突与回收站，剔除一切凭据字段。
export function exportManifest({ scope, records = {}, tombstones = {}, conflicts = {}, trash = {} } = {}) {
  const owner = scopeFor(scope);
  const clean = (value) => stripSecrets(object(value) ? value : {});
  return {
    schema: SYNC_SCHEMA,
    db: DB_NAME,
    version: DB_VERSION,
    scope: owner,
    records: clean(records),
    tombstones: clean(tombstones),
    conflicts: clean(conflicts),
    trash: clean(trash),
    counts: {
      records: Object.keys(clean(records)).length,
      tombstones: Object.keys(clean(tombstones)).length,
      conflicts: Object.keys(clean(conflicts)).length,
      trash: Object.keys(clean(trash)).length,
    },
  };
}

// 账号注销：只处理该账号前缀的键，访客空间与其他账号的数据一律不动。
export function purgeScope({ user, keys = [] } = {}) {
  const owner = str(user, 120);
  if (!owner) return { stores: [], keys: [] };
  const prefix = scopedKey(owner, "");
  const targets = (Array.isArray(keys) ? keys : []).filter(
    (item) => typeof item === "string" && item.startsWith(prefix),
  );
  return { stores: Object.keys(V4_STORES), keys: [...new Set(targets)] };
}

export function isSessionOrCacheKey(key) {
  const value = str(key, 400);
  return value.startsWith(SESSION_PREFIX) || value.includes(":cache:");
}

// 退出登录：清凭据与内存缓存，保留待发队列、已同步记录、墓碑与回收站。
export function logoutPlan({ keys = [] } = {}) {
  const clear = [];
  const keep = [];
  for (const key of Array.isArray(keys) ? keys : []) {
    if (typeof key !== "string") continue;
    if (isSessionOrCacheKey(key)) clear.push(key);
    else keep.push(key);
  }
  return { clear, keep };
}

// 云服务故障或额度耗尽时，本机读写不受影响，只是同步暂停。
export function localAvailability({ online = true, quotaExhausted = false, serviceDown = false } = {}) {
  const syncPaused = !online || quotaExhausted || serviceDown;
  return {
    canRead: true,
    canWrite: true,
    sync: syncPaused ? "paused" : "active",
    reason: serviceDown ? "云服务故障" : quotaExhausted ? "额度耗尽" : !online ? "离线" : "",
  };
}

export function displayState(state) {
  return STATE_LABELS[state] || STATE_LABELS.local;
}
export { syncState };
