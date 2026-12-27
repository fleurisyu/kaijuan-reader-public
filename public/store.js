// Books and their annotations have independent records so a stale view cannot
// overwrite another page's annotations when it saves reading progress.
import { createExport } from "./backup.js";
import { SCHEMA, planBook, tombstoneSource } from "./migrate.js";
import { GUEST_DB, isSpaceName } from "./reading-space.js";

// 阅读空间：不同账号各自一份同构 v3 书库。访客空间仍是原来的 kaijuan，
// 从未被改名、清空或升级；切换空间只改变后续读写落在哪个库。
export { GUEST_DB };
const handles = new Map();
let activeName = GUEST_DB;
export function activeSpace() {
  return activeName;
}
export function openSpace(name = GUEST_DB) {
  const target = isSpaceName(name) ? name : GUEST_DB;
  if (handles.has(target)) return handles.get(target);
  const ready = new Promise((resolve, reject) => {
    const open = indexedDB.open(target, 3);
    open.onupgradeneeded = (event) => {
      const db = open.result;
      if (event.oldVersion < 1) {
        db.createObjectStore("shelf", { keyPath: "id" });
        db.createObjectStore("texts");
        db.createObjectStore("marks", { keyPath: "id" }).createIndex(
          "book",
          "book",
        );
      }
      // v2 只新增迁移前的自动备份仓，既有仓名与键不变。
      if (event.oldVersion < 2)
        db.createObjectStore("backups", { keyPath: "id" });
      // v3 新增跨书笔记本与独立条目；书籍、勾画与备份仓原样保留。
      if (event.oldVersion < 3) {
        db.createObjectStore("notebooks", { keyPath: "id" });
        const copies = db.createObjectStore("copies", { keyPath: "id" });
        copies.createIndex("notebook", "notebook");
        copies.createIndex("book", "book");
      }
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  handles.set(target, ready);
  return ready;
}
// 打开本身可能因版本过新或浏览器拒绝而失败；启动流程需要单独接住，避免误报保存失败。
const ready = openSpace(GUEST_DB);
export const opened = ready;
export function setActiveSpace(name = GUEST_DB) {
  const target = isSpaceName(name) ? name : GUEST_DB;
  activeName = target;
  return openSpace(target);
}
// 账号注销时删除该账号的阅读库；访客库永不删除，其他账号的库不受影响。
export function deleteSpace(name = GUEST_DB) {
  const target = isSpaceName(name) ? name : GUEST_DB;
  if (target === GUEST_DB) return Promise.resolve(false);
  const handle = handles.get(target);
  handles.delete(target);
  const closing = handle ? handle.then((db) => db.close()).catch(() => {}) : Promise.resolve();
  return closing.then(() => new Promise((resolve) => {
    const request = indexedDB.deleteDatabase(target);
    request.onsuccess = () => resolve(true);
    request.onerror = () => resolve(false);
    request.onblocked = () => resolve(false);
  }));
}
const current = () => openSpace(activeName);
async function transaction(names, mode, work) {
  const db = await current();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(names, mode);
    let result;
    try {
      result = work(...names.map((name) => tx.objectStore(name)));
    } catch (error) {
      // 同步写入异常必须中止事务，避免已排队的写入单独提交。
      try {
        tx.abort();
      } catch {}
      reject(error);
      return;
    }
    tx.oncomplete = () => resolve(result?.result);
    tx.onabort = () => reject(tx.error || Error("存储失败"));
  });
}
export const books = () =>
  transaction(["shelf"], "readonly", (s) => s.getAll());
export const textFor = (id) =>
  transaction(["texts"], "readonly", (s) => s.get(id));
export const annotations = (id) =>
  transaction(["marks"], "readonly", (s) => s.index("book").getAll(id));
export const addBook = ({
  id,
  title,
  cover,
  text,
  chapters = [],
  created = Date.now(),
}) =>
  transaction(["shelf", "texts"], "readwrite", (s, t) => {
    // The text key enforces uniqueness. Reimport can reuse a removed book's location.
    t.add(text, id);
    const request = s.get(id);
    request.onsuccess = () => {
      // 重导同一文件时保留彩签、返回书签、进度与迁移状态，只补正文本地标记。
      const {
        removed,
        pendingText,
        position = 0,
        tags = [],
        ...kept
      } = request.result || {};
      s.put({
        ...kept,
        id,
        title,
        cover,
        created,
        position,
        tags,
        // 重导仅更新原始目录。手动目录 customChapters 已随 kept 保留。
        chapters: Array.isArray(chapters) ? chapters : [],
        textLength: text.length,
        schema: SCHEMA,
      });
    };
  });
export const removeBook = (id, clearData, sample) =>
  transaction(["shelf", "texts", "marks"], "readwrite", (s, t, m) => {
    const request = s.get(id);
    request.onsuccess = () => {
      const item = request.result;
      if (!item || item.removed) return;
      t.delete(id);
      if (!clearData) {
        s.put({ ...item, removed: true });
        return;
      }
      // Remember dismissed samples so startup won't recreate them.
      if (sample) s.put({ id, removed: true });
      else s.delete(id);
      const cursor = m.index("book").openCursor(id);
      cursor.onsuccess = () => {
        if (!cursor.result) return;
        cursor.result.delete();
        cursor.result.continue();
      };
    };
  });
export const changeBook = (id, fields) =>
  transaction(["shelf"], "readwrite", (s) => {
    const request = s.get(id);
    request.onsuccess = () => {
      if (!request.result || request.result.removed)
        return s.transaction.abort();
      s.put({ ...request.result, ...fields });
    };
  });
// Both marks and AI answers have their own IDs. Erasing a mark leaves its answers intact.
export const addEntry = (m) =>
  transaction(["shelf", "marks"], "readwrite", (s, marks) => {
    const request = s.get(m.book);
    request.onsuccess = () => {
      if (!request.result || request.result.removed)
        return s.transaction.abort();
      marks.add(m);
    };
  });
export const editMark = (id, note) =>
  transaction(["marks"], "readwrite", (s) => {
    const request = s.get(id);
    request.onsuccess = () => {
      if (request.result) s.put({ ...request.result, note });
    };
  });
export const eraseEntry = (id) =>
  transaction(["marks"], "readwrite", (s) => {
    const request = s.get(id);
    request.onsuccess = () => {
      const entry = request.result;
      const patch = tombstoneSource(entry);
      if (patch) {
        // 删除已并入钢笔的旧荧光批注时，同事务清空来源文字并留下墓碑，
        // 日常导出与后续迁移都不能再把它恢复。
        const source = s.get(entry.migratedFrom);
        source.onsuccess = () => {
          if (source.result) s.put({ ...source.result, ...patch });
          s.delete(id);
          s.transaction.commit();
        };
        return;
      }
      s.delete(id);
      // Queue commit now, even if the reader reloads immediately after confirmation.
      s.transaction.commit();
    };
  });
// 字位校正只改定位字段，不动笔记、回答与所属书籍。
export const moveEntry = (id, fields) =>
  transaction(["marks"], "readwrite", (s) => {
    const request = s.get(id);
    request.onsuccess = () => {
      if (request.result) s.put({ ...request.result, ...fields });
    };
  });
// 跨书笔记本与条目分开存放：改名、换封面只改本子；条目副本不改动原书记录。
export const notebooks = () =>
  transaction(["notebooks"], "readonly", (s) => s.getAll());
export const allCopies = () =>
  transaction(["copies"], "readonly", (s) => s.getAll());
export const copiesFor = (id) =>
  transaction(["copies"], "readonly", (s) =>
    s.index("notebook").getAll(id),
  );
export const copiesForBook = (id) =>
  transaction(["copies"], "readonly", (s) => s.index("book").getAll(id));
export const addNotebook = (item) =>
  transaction(["notebooks"], "readwrite", (s) => s.put(item));
export const changeNotebook = (id, fields) =>
  transaction(["notebooks"], "readwrite", (s) => {
    const request = s.get(id);
    request.onsuccess = () => {
      if (request.result) s.put({ ...request.result, ...fields });
    };
  });
export const addCopy = (item) =>
  transaction(["notebooks", "copies"], "readwrite", (s, c) => {
    const request = s.get(item.notebook);
    request.onsuccess = () => {
      // 笔记本不存在时整笔回退，避免出现没有归属的条目。
      if (!request.result) return s.transaction.abort();
      c.add(item);
    };
  });
export const editCopy = (id, fields) =>
  transaction(["copies"], "readwrite", (s) => {
    const request = s.get(id);
    request.onsuccess = () => {
      if (request.result) s.put({ ...request.result, ...fields });
    };
  });
export const eraseCopy = (id) =>
  transaction(["copies"], "readwrite", (s) => s.delete(id));
// 删除整本笔记本：本子与其中全部摘录副本、想法在同一事务里删除；
// 书籍、勾画、AI 回答与其他笔记本不参与该事务，因此不受影响。
export const removeNotebook = (id) =>
  transaction(["notebooks", "copies"], "readwrite", (s, c) => {
    s.delete(id);
    const cursor = c.index("notebook").openCursor(id);
    cursor.onsuccess = () => {
      if (!cursor.result) return;
      cursor.result.delete();
      cursor.result.continue();
    };
  });
export async function snapshot() {
  const db = await current();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      ["shelf", "marks", "texts", "notebooks", "copies"],
      "readonly",
    );
    const shelf = tx.objectStore("shelf").getAll();
    const marks = tx.objectStore("marks").getAll();
    const texts = tx.objectStore("texts").getAllKeys();
    const notebooks = tx.objectStore("notebooks").getAll();
    const copies = tx.objectStore("copies").getAll();
    tx.oncomplete = () =>
      resolve({
        books: shelf.result,
        marks: marks.result,
        textIds: texts.result,
        notebooks: notebooks.result,
        copies: copies.result,
      });
    tx.onabort = () => reject(tx.error || Error("读取失败"));
  });
}
export const saveBackup = (record) =>
  transaction(["backups"], "readwrite", (s) => {
    s.put(record);
  });
// 恢复只在一个事务内补缺失书目、记录、笔记本与条目；任一步失败即整体回退，不产生半套数据。
export const applyImport = ({
  books = [],
  records = [],
  notebooks = [],
  copies = [],
} = {}) =>
  transaction(["shelf", "marks", "notebooks", "copies"], "readwrite",
    (s, m, n, c) => {
      for (const book of books) s.put(book);
      for (const record of records) m.put(record);
      for (const notebook of notebooks) n.put(notebook);
      for (const copy of copies) c.put(copy);
    });
// 完整备份与正文同步需要「键 + 正文」；texts 仓无 keyPath，键与值要一起读。
export async function textEntries() {
  const db = await current();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(["texts"], "readonly");
    const keys = tx.objectStore("texts").getAllKeys();
    const values = tx.objectStore("texts").getAll();
    tx.oncomplete = () => {
      const out = {};
      const ids = keys.result || [];
      const texts = values.result || [];
      ids.forEach((id, i) => { if (typeof texts[i] === "string") out[id] = texts[i]; });
      resolve(out);
    };
    tx.onabort = () => reject(tx.error || Error("读取正文失败"));
  });
}

// 完整备份恢复专用：书目、批注、笔记本、摘录与整书正文在**同一个事务**里写入，
// 任一步失败由 IndexedDB 整体回退，不会出现「书回来了但正文没回来」的半套数据。
export function applyFullRestore({
  books = [], records = [], notebooks = [], copies = [], texts = {}, deletes = {},
} = {}) {
  return transaction(["shelf", "marks", "notebooks", "copies", "texts"], "readwrite",
    (s, m, n, c, t) => {
      for (const [store, ids] of [
        [s, deletes.books], [m, deletes.records], [n, deletes.notebooks], [c, deletes.copies],
      ])
        for (const id of Array.isArray(ids) ? ids : []) store.delete(id);
      for (const id of Array.isArray(deletes.texts) ? deletes.texts : []) t.delete(id);
      for (const book of books) s.put(book);
      for (const record of records) m.put(record);
      for (const notebook of notebooks) n.put(notebook);
      for (const copy of copies) c.put(copy);
      for (const [id, text] of Object.entries(texts || {}))
        if (typeof text === "string") t.put(text, id);
    });
}

// 写库后复核不通过时，用恢复前的完整快照整体还原（同样单事务，可重复执行）。
export function rollbackFullRestore({
  books = [], marks = [], notebooks = [], copies = [], texts = {},
} = {}) {
  return transaction(["shelf", "marks", "notebooks", "copies", "texts"], "readwrite",
    (s, m, n, c, t) => {
      for (const store of [s, m, n, c, t]) store.clear();
      for (const book of books) s.put(book);
      for (const record of marks) m.put(record);
      for (const notebook of notebooks) n.put(notebook);
      for (const copy of copies) c.put(copy);
      for (const [id, text] of Object.entries(texts || {}))
        if (typeof text === "string") t.put(text, id);
    });
}

// 持续双向同步专用落地事务：与「手动备份只补缺失」的 applyImport 完全分开。
// 远端已在契约层判过版本，这里按最新有效版本覆盖本机字段，并真正传播删除与正文。
export function applySyncPlan({
  books = [],
  records = [],
  notebooks = [],
  copies = [],
  texts = {},
  deletes = {},
} = {}) {
  return transaction(["shelf", "marks", "notebooks", "copies", "texts"], "readwrite",
    (s, m, n, c, t) => {
      for (const [store, ids] of [
        [s, deletes.books], [m, deletes.records], [n, deletes.notebooks], [c, deletes.copies],
      ])
        for (const id of Array.isArray(ids) ? ids : []) store.delete(id);
      for (const id of Array.isArray(deletes.texts) ? deletes.texts : []) t.delete(id);
      for (const book of books) s.put(book);
      for (const record of records) m.put(record);
      for (const notebook of notebooks) n.put(notebook);
      for (const copy of copies) c.put(copy);
      for (const [id, text] of Object.entries(texts || {}))
        if (typeof text === "string") t.put(text, id);
    });
}

// 按书级联删除：书、正文与该书的勾画一起移除，避免下一次快照把记录重生。
export function removeBookEverywhere(id) {
  return transaction(["shelf", "texts", "marks"], "readwrite", (s, t, m) => {
    s.delete(id);
    t.delete(id);
    const cursor = m.index("book").openCursor(id);
    cursor.onsuccess = () => {
      if (!cursor.result) return;
      cursor.result.delete();
      cursor.result.continue();
    };
  });
}

// 按书迁移：先写迁移前备份，再在单个事务里提交该书的全部改动。
export async function migrate({ now = Date.now() } = {}) {
  const summary = { books: 0, tags: 0, notes: 0, failed: [] };
  for (const item of await books()) {
    if ((item.schema ?? 1) >= SCHEMA) continue;
    try {
      const entries = await annotations(item.id);
      const text = item.removed ? "" : (await textFor(item.id)) || "";
      const plan = planBook(item, entries, text, { now });
      if (!plan) continue;
      await saveBackup({
        id: "pre-migration:" + item.id,
        kind: "pre-migration",
        createdAt: now,
        payload: createExport(
          { books: [item], marks: entries },
          { now, includeRemoved: true },
        ),
      });
      await transaction(["shelf", "marks"], "readwrite", (s, m) => {
        s.put(plan.book);
        for (const write of plan.writes) m.put(write);
      });
      summary.books++;
      summary.tags += plan.stats.tags;
      summary.notes += plan.stats.notes;
    } catch (error) {
      summary.failed.push({
        id: item.id,
        title: item.title,
        message: error?.message || "迁移失败",
      });
    }
  }
  return summary;
}
