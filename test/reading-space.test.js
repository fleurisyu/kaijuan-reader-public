// 账号与阅读数据隔离：从数据库名与归属规则层验证，而不是靠隐藏界面。
import test from "node:test";
import assert from "node:assert/strict";
import {
  GUEST_DB,
  SPACE_FLAG,
  OWNER_PREFIX,
  activatePersistedSpace,
  claimPlan,
  isAccountSpace,
  ownerKey,
  persistActiveSpace,
  readActiveSpace,
  spaceDecision,
  spaceNameFor,
  spaceSummary,
  SPACE_RULES,
} from "../public/reading-space.js";

const A = "acct-alpha";
const B = "acct-beta";

test("访客空间固定为原库，账号空间互相独立且可复现", () => {
  assert.equal(spaceNameFor(""), GUEST_DB);
  assert.equal(spaceNameFor("guest"), GUEST_DB);
  assert.equal(GUEST_DB, "kaijuan");
  assert.notEqual(spaceNameFor(A), spaceNameFor(B));
  assert.equal(spaceNameFor(A), spaceNameFor(A));
  assert.ok(isAccountSpace(spaceNameFor(A)));
  assert.ok(!isAccountSpace(GUEST_DB));
  assert.equal(ownerKey(spaceNameFor(A)), OWNER_PREFIX + spaceNameFor(A));
  assert.equal(ownerKey(GUEST_DB), "");
});

test("退出登录回访客空间，切换账号换空间且需要重载", () => {
  const a = spaceDecision({ user: A, active: GUEST_DB });
  assert.equal(a.space, spaceNameFor(A));
  assert.equal(a.reload, true);
  assert.equal(a.claimRequired, true);
  const b = spaceDecision({ user: B, active: a.space });
  assert.equal(b.space, spaceNameFor(B));
  assert.equal(b.reload, true);
  const out = spaceDecision({ user: "", active: b.space });
  assert.equal(out.space, GUEST_DB);
  assert.equal(out.reload, true);
  assert.match(SPACE_RULES.logout, /不清空/);
});

test("归属不符的账号空间绝不激活", () => {
  const wrong = spaceDecision({ user: B, active: spaceNameFor(A), owner: A });
  assert.equal(wrong.space, GUEST_DB);
  assert.match(wrong.reason, /归属/);
  const ok = spaceDecision({ user: A, active: spaceNameFor(A), owner: A });
  assert.equal(ok.space, spaceNameFor(A));
  assert.equal(ok.reload, false);
});

test("持久化只存空间名，启动激活发生在读取书库之前", () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  assert.equal(readActiveSpace(storage), GUEST_DB);
  assert.equal(persistActiveSpace(spaceNameFor(A), storage), spaceNameFor(A));
  assert.equal(store.get(SPACE_FLAG), spaceNameFor(A));
  const calls = [];
  const storeModule = { setActiveSpace: (name) => { calls.push(name); } };
  assert.equal(activatePersistedSpace({ storage, storeModule }), spaceNameFor(A));
  assert.deepEqual(calls, [spaceNameFor(A)]);
  persistActiveSpace(GUEST_DB, storage);
  assert.equal(activatePersistedSpace({ storage, storeModule }), GUEST_DB);
  assert.equal(calls.length, 1);
  store.set(SPACE_FLAG, "kaijuan-space-EVIL");
  assert.equal(readActiveSpace(storage), GUEST_DB);
  assert.equal(activatePersistedSpace({ storage, storeModule }), GUEST_DB);
});

test("首次认领必须显式确认且不改动访客库", () => {
  assert.equal(claimPlan({ user: A, books: [{ id: "b1" }] }).decision, "keep");
  const claim = claimPlan({ user: A, books: [{ id: "b1" }, { id: "b2" }], decision: "claim" });
  assert.equal(claim.space, spaceNameFor(A));
  assert.equal(claim.books.length, 2);
  assert.match(claim.notice, /访客书库原样保留/);
  const summary = spaceSummary({ active: claim.space, user: A, owner: A });
  assert.equal(summary.isGuest, false);
  assert.equal(summary.owner, A);
  assert.equal(summary.guest, GUEST_DB);
});
