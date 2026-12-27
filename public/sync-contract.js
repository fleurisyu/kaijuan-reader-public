// 第五阶段同步契约 v2：只描述「变更小纸条」的形状、账号隔离、幂等合并与删除/恢复语义，
// 不接触 IndexedDB、网络或界面。纯函数便于用 node:test 覆盖迁移、隔离、误删与恢复。
//
// v2 修订要点（对应独立审阅意见）：
// 1. 所有去重键都带账号，两个账号的同名 change.id 不再互相吞掉。
// 2. 删除与恢复改为明确的版本语义，不依赖客户端时间戳授权复活。
// 3. 记录身份由「账号 + 实体类型 + 实体 ID」共同确定，book/text 同 ID 不串扰。
// 4. 并发删除与编辑、迟到旧版本分别有明确处理，不静默覆盖。
// 5. 正文对完整解析文本做 SHA-256 校验并保留解析版本信息。
// 6. 排序以服务端单调序号优先，兼容设备时钟不一致；支持跨批次重试去重。

export const SYNC_SCHEMA = 2;
export const PARSER_VERSION = 1;
export const ENTITIES = Object.freeze([
  "book",
  "record",
  "notebook",
  "copy",
  "text",
]);
export const OPS = Object.freeze(["put", "delete", "restore"]);
export const STATE_LABELS = Object.freeze({
  unsaved: "尚未保存",
  local: "本机已保存",
  queued: "同步中",
  synced: "已同步",
  conflict: "待处理",
});

const str = (value, max = 200) =>
  typeof value === "string" ? value.slice(0, max) : "";
const int = (value, fallback = 0) =>
  Number.isSafeInteger(value) && value >= 0 ? value : fallback;
const object = (value) =>
  !!value && typeof value === "object" && !Array.isArray(value);
const rotr = (x, n) => (x >>> n) | (x << (32 - n));

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

// 同步 SHA-256：浏览器与 Node 都能运行，不依赖 node:crypto 或异步 subtle.digest。
export function sha256Hex(text) {
  const bytes = new TextEncoder().encode(typeof text === "string" ? text : "");
  const bitLength = bytes.length * 8;
  const blocks = Math.ceil((bytes.length + 9) / 64);
  const buffer = new Uint8Array(blocks * 64);
  buffer.set(bytes);
  buffer[bytes.length] = 0x80;
  const view = new DataView(buffer.buffer);
  view.setUint32(buffer.length - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(buffer.length - 4, bitLength >>> 0);
  const h = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ];
  const w = new Int32Array(64);
  for (let offset = 0; offset < buffer.length; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getInt32(offset + i * 4);
    for (let i = 16; i < 64; i++) {
      const p = w[i - 15];
      const q = w[i - 2];
      const s0 = rotr(p, 7) ^ rotr(p, 18) ^ (p >>> 3);
      const s1 = rotr(q, 17) ^ rotr(q, 19) ^ (q >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + SHA256_K[i] + w[i]) | 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) | 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    h[0] = (h[0] + a) | 0;
    h[1] = (h[1] + b) | 0;
    h[2] = (h[2] + c) | 0;
    h[3] = (h[3] + d) | 0;
    h[4] = (h[4] + e) | 0;
    h[5] = (h[5] + f) | 0;
    h[6] = (h[6] + g) | 0;
    h[7] = (h[7] + hh) | 0;
  }
  return h.map((item) => (item >>> 0).toString(16).padStart(8, "0")).join("");
}

// 账号隔离：本地队列、缓存、草稿与迟到响应都必须带账号前缀，退出或切换账号后不可见。
export function scopedKey(user, ...parts) {
  const owner = str(user, 120);
  if (!owner) return "";
  return [
    "kaijuan",
    "sync",
    owner,
    ...parts.map((part) => str(part, 160)),
  ].join(":");
}

// 记录身份：账号 + 实体类型 + 实体 ID。不同实体使用相同 entityId 时不互相干扰。
export function recordKey(user, entity, entityId) {
  const owner = str(user, 120);
  const kind = str(entity, 24);
  const id = str(entityId, 200);
  if (!owner || !kind || !id) return "";
  return [owner, kind, id].join("|");
}

export function isScopedFor(user, change) {
  const owner = str(user, 120);
  return !!owner && str(change?.user, 120) === owner;
}

// 跨批次重试与服务端已应用记录都按「账号 + 变更 ID」记账。
export function changeKey(change) {
  const owner = str(change?.user, 120);
  const id = str(change?.id, 160);
  return owner && id ? [owner, id].join("|") : "";
}

export function normalizeChange(value) {
  if (!object(value)) return null;
  const id = str(value.id, 160);
  const user = str(value.user, 120);
  const device = str(value.device, 120);
  const entity = str(value.entity, 24);
  const entityId = str(value.entityId, 200);
  const op = str(value.op, 12);
  if (!id || !user || !device || !entityId) return null;
  if (!ENTITIES.includes(entity) || !OPS.includes(op)) return null;
  if (!Number.isSafeInteger(value.rev) || value.rev < 1) return null;
  const payload = op !== "delete" && object(value.payload) ? value.payload : null;
  if (op !== "delete" && !payload) return null;
  return {
    id,
    user,
    device,
    entity,
    entityId,
    op,
    rev: value.rev,
    baseRev: int(value.baseRev, 0),
    // 服务端单调序号；本地离线期间为 0，联网后由服务端分配。
    seq: int(value.seq, 0),
    at: int(value.at, 0),
    payload,
    schema: SYNC_SCHEMA,
  };
}

// 跨批次重试：applied 是已成功应用的变更键（字符串数组或 Set），重复提交不再生效。
export function dedupeChanges(changes = [], applied = []) {
  const appliedKeys = applied instanceof Set ? applied : new Set(
    (Array.isArray(applied) ? applied : []).map((item) => str(item, 400)),
  );
  const ids = new Set(appliedKeys);
  const versions = new Set();
  const kept = [];
  for (const raw of changes) {
    const change = normalizeChange(raw);
    if (!change) continue;
    const key = changeKey(change);
    const version = [
      change.user,
      change.device,
      change.entity,
      change.entityId,
      change.rev,
      change.op,
    ].join("|");
    if (ids.has(key) || versions.has(version)) continue;
    ids.add(key);
    versions.add(version);
    kept.push(change);
  }
  return kept;
}

// 对完整解析正文做一致性校验，并保留解析版本；不靠长度与首尾片段猜测。
export function textSignature(text, parserVersion = PARSER_VERSION) {
  const value = typeof text === "string" ? text : "";
  const bytes = new TextEncoder().encode(value);
  return {
    schema: SYNC_SCHEMA,
    parserVersion: int(parserVersion, PARSER_VERSION) || PARSER_VERSION,
    chars: value.length,
    length: bytes.length,
    digest: sha256Hex(value),
  };
}

export function sameTextSignature(a, b) {
  if (!object(a) || !object(b)) return false;
  if (!a.digest || !b.digest) return false;
  return (
    a.digest === b.digest &&
    a.length === b.length &&
    a.chars === b.chars &&
    int(a.parserVersion, PARSER_VERSION) === int(b.parserVersion, PARSER_VERSION) &&
    int(a.schema, 0) === SYNC_SCHEMA &&
    int(b.schema, 0) === SYNC_SCHEMA
  );
}

// 字位是真值；引文只在唯一命中时允许重定位，匹配不唯一一律保留为未定位。
export function anchorStatus(text, anchor = {}) {
  const value = typeof text === "string" ? text : "";
  const start = Number.isInteger(anchor?.start) ? anchor.start : -1;
  const end = Number.isInteger(anchor?.end) ? anchor.end : -1;
  const quote = typeof anchor?.quote === "string" ? anchor.quote : "";
  if (start < 0 || end < start || end > value.length) return "unlocated";
  if (!quote) return "legacy";
  if (value.slice(start, end) === quote) return "exact";
  let hits = 0;
  for (let at = value.indexOf(quote); at !== -1; at = value.indexOf(quote, at + 1))
    hits++;
  return hits === 1 ? "relocate" : "ambiguous";
}

// 墓碑胜负只按服务端序号与逻辑版本，不用客户端时间戳授权。
function tombstoneWins(next, current) {
  if (!current) return true;
  if (next.seq !== current.seq) return next.seq > current.seq;
  if (next.rev !== current.rev) return next.rev > current.rev;
  return next.at >= current.at;
}

function readTombstone(value) {
  if (object(value))
    return {
      seq: int(value.seq, 0),
      rev: int(value.rev, 0),
      at: int(value.at, 0),
      device: str(value.device, 120),
    };
  // v1 的纯时间戳墓碑没有版本语义，保守视为 rev 0。
  return { seq: 0, rev: 0, at: int(value, 0), device: "" };
}

// 只产出「要写入什么」，不直接写库：空云库不清空本地，空设备不清空云端。
// local / tombstones / textSignatures 的键统一为 recordKey(user, entity, entityId)。
export function planMerge(
  {
    changes = [],
    local = {},
    tombstones = {},
    user,
    textSignatures = {},
    applied = [],
  } = {},
) {
  const owner = str(user, 120);
  const plan = { apply: [], conflicts: [], skipped: [], rejected: [] };
  if (!owner) {
    for (const raw of changes)
      plan.rejected.push({ change: raw ?? null, reason: "缺少账号标识，未处理" });
    return plan;
  }
  const accepted = [];
  for (const change of dedupeChanges(changes, applied)) {
    if (!isScopedFor(owner, change)) {
      plan.rejected.push({ change, reason: "账号不匹配，未处理" });
      continue;
    }
    accepted.push(change);
  }
  const deleted = new Map();
  for (const [key, value] of Object.entries(tombstones ?? {}))
    deleted.set(key, readTombstone(value));
  // 本批次里已知的「编辑最高版本」= 本机状态与所有 put 变更的最大 rev。
  // 低于它的删除是迟到旧版本删除，不能预先变成墓碑去挡住较新的编辑，
  // 否则服务端并发写入或断网恢复时会出现「旧删除反而生效」的反向覆盖。
  const latestPutRev = new Map();
  for (const [key, item] of Object.entries(local ?? {}))
    latestPutRev.set(key, int(object(item) ? item.rev : item, 0));
  for (const change of accepted) {
    if (change.op !== "put") continue;
    const key = recordKey(owner, change.entity, change.entityId);
    latestPutRev.set(key, Math.max(int(latestPutRev.get(key), 0), change.rev));
  }
  const staleDeletes = new Set();
  for (const change of accepted) {
    if (change.op !== "delete") continue;
    const key = recordKey(owner, change.entity, change.entityId);
    if (change.rev < int(latestPutRev.get(key), 0)) {
      staleDeletes.add(change.id);
      continue;
    }
    const next = {
      seq: change.seq,
      rev: change.rev,
      at: change.at,
      device: change.device,
    };
    if (tombstoneWins(next, deleted.get(key))) deleted.set(key, next);
  }
  // 服务端序号优先，其次逻辑版本，时间戳只作同序号时的辅助排序。
  const ordered = [...accepted].sort(
    (a, b) =>
      a.seq - b.seq ||
      a.rev - b.rev ||
      a.at - b.at ||
      a.id.localeCompare(b.id),
  );
  const state = new Map(
    Object.entries(local ?? {}).map(([key, item]) => [
      key,
      object(item) ? item : {},
    ]),
  );
  for (const change of ordered) {
    const key = recordKey(owner, change.entity, change.entityId);
    const tomb = deleted.get(key);
    const current = state.get(key);
    const localRev = int(current?.rev, 0);

    if (change.op === "delete") {
      // 并发删除与编辑：基于旧版本的异地删除不能静默盖掉较新修改。
      if (
        current &&
        str(current.device, 120) !== change.device &&
        change.baseRev < localRev
      ) {
        plan.conflicts.push({
          kind: "delete-vs-edit",
          entity: change.entity,
          entityId: change.entityId,
          local: current,
          remote: change,
          conflictId: scopedKey(owner, "conflict", change.entity, change.entityId, change.id),
        });
        continue;
      }
      // 迟到的旧版本删除（含同设备基于旧版本发出的删除）不得覆盖较新记录；
      // 同一批次重试或断网恢复时这类变更会反复到达，必须先比版本再谈墓碑。
      const localSeq = int(current?.seq, 0);
      const sameDevice = !!current && str(current.device, 120) === change.device;
      if (staleDeletes.has(change.id)) {
        plan.skipped.push({ change, reason: "迟到的旧版本删除，不覆盖较新记录" });
        continue;
      }
      if (
        current &&
        (change.rev < localRev ||
          (change.rev === localRev && change.seq < localSeq) ||
          (sameDevice && change.baseRev < localRev))
      ) {
        // 若预聚合的墓碑正是这条迟到删除，撤销它，避免把较新记录误锁为「已删除」。
        const winning = deleted.get(key);
        if (
          winning &&
          winning.seq === change.seq &&
          winning.rev === change.rev &&
          winning.device === change.device
        )
          deleted.delete(key);
        plan.skipped.push({ change, reason: "迟到的旧版本删除，不覆盖较新记录" });
        continue;
      }
      const winning = deleted.get(key);
      if (
        winning &&
        (winning.seq !== change.seq ||
          winning.rev !== change.rev ||
          winning.device !== change.device)
      ) {
        plan.skipped.push({ change, reason: "已有更新的删除记录" });
        continue;
      }
      plan.apply.push(change);
      state.delete(key);
      continue;
    }

    if (change.op === "restore") {
      // 显式恢复：必须指向当前墓碑或其之后的版本，迟到旧设备不能靠较晚的时钟复活。
      if (!tomb || change.baseRev < tomb.rev) {
        plan.skipped.push({ change, reason: "缺少有效的恢复依据，不复活" });
        continue;
      }
      deleted.delete(key);
      plan.apply.push(change);
      state.set(key, {
        rev: change.rev,
        device: change.device,
        at: change.at,
        payload: change.payload,
      });
      continue;
    }

    if (tomb) {
      plan.skipped.push({ change, reason: "已确认删除，需显式恢复" });
      continue;
    }
    if (change.entity === "text") {
      const expected = textSignatures[key];
      if (expected && !sameTextSignature(expected, change.payload?.signature)) {
        plan.skipped.push({ change, reason: "正文版本不同，需校验锚点" });
        continue;
      }
      if (!change.payload?.signature) {
        plan.skipped.push({ change, reason: "缺少正文解析版本签名" });
        continue;
      }
    }
    // 两台设备基于同一旧版本分别修改：保留两份供读者选择，不静默覆盖。
    // 分叉判定必须先于「迟到旧版本」：本机在离线期间可能连涨几个版本，
    // 版本号更高不代表已经看过对方从同一基础版本发出的改动。
    if (
      current &&
      str(current.device, 120) !== change.device &&
      change.baseRev < localRev
    ) {
      plan.conflicts.push({
        kind: "edit-vs-edit",
        entity: change.entity,
        entityId: change.entityId,
        local: current,
        remote: change,
        conflictId: scopedKey(owner, "conflict", change.entity, change.entityId, change.id),
      });
      continue;
    }
    // 同设备或跨设备迟到的旧版本都不允许覆盖较新状态。
    if (change.rev < localRev || (change.rev === localRev && change.seq < int(current?.seq, 0))) {
      plan.skipped.push({ change, reason: "迟到旧版本，不覆盖较新状态" });
      continue;
    }
    plan.apply.push(change);
    state.set(key, {
      rev: change.rev,
      seq: change.seq,
      device: change.device,
      at: change.at,
      payload: change.payload,
    });
  }
  return plan;
}

// 界面状态只区分本机已保存、同步中、已同步、待处理，写入失败不算已保存。
export function syncState({
  saved = false,
  queued = false,
  syncedAt = 0,
  conflict = false,
} = {}) {
  if (conflict) return "conflict";
  if (!saved) return "unsaved";
  if (queued) return "queued";
  if (int(syncedAt, 0) > 0) return "synced";
  return "local";
}
