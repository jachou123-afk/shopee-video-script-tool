import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import worker, { LineActivation, warehouseLocationBucket } from "../src/index.js";
import { loadSnapshot, snapshotValueHash } from "../src/snapshot-blocks.js";
import { buildStableOrderTables, orderStableHash, readStableSkuTransactions } from "../src/order-stable.js";
import { lineOrderContentType, orderSyncModeHeader } from "../src/order-stream.js";

const baseTime = Date.now() - 60 * 60 * 1000;
const at = minute => new Date(baseTime + minute * 60000).toISOString();
const quota = "Exceeded allowed rows written in Durable Objects free tier.";
function fixture(enabled = true) {
  const values = new Map(), calls = [], faults = { put: null, delete: null };
  const storage = {
    async get(key) { return structuredClone(values.get(key)); },
    async put(key, value) {
      calls.push(["put", key]);
      const error = faults.put?.(key, value); if (error) throw new Error(error);
      values.set(key, structuredClone(value));
    },
    async delete(key) {
      calls.push(["delete", key]);
      const error = faults.delete?.(key); if (error) throw new Error(error);
      return values.delete(key);
    },
  };
  const env = { ERP_ORDER_STABLE_STORAGE: String(enabled) };
  const object = new LineActivation({ storage }, env);
  async function post(path, body, target = object) {
    const response = await target.fetch(new Request("https://local" + path, { method: "POST", body: JSON.stringify(body) }));
    return { status: response.status, data: await response.json() };
  }
  const push = (orders, minute = 0) => post("/erp-orders/sync", { orders, retentionDays: 90, updatedAt: at(minute) });
  const active = () => loadSnapshot(storage, values.get("erp-order-active"));
  return { values, calls, faults, storage, env, object, post, push, active };
}
function order(index, size = 0) {
  const transactionNo = String(10760000 + index), number = "0350000-" + transactionNo;
  const items = [
    { orderNo: "ORDER-" + transactionNo, subOrderNo: "0350000" + transactionNo, sku: "A817-01", name: "測試甲" + "品".repeat(size), style: "粉", quantity: 2, unitPrice: 12.5, subtotalAmount: 25, warehouseArea: "02-L09-03/T2" },
    { orderNo: "ORDER-" + transactionNo, subOrderNo: "0350000" + transactionNo, sku: "A817-02", name: "測試乙", style: "藍", quantity: 1, unitPrice: 14, subtotalAmount: 14, warehouseArea: "04-R01-01" },
  ];
  return { transactionNo, status: "新訂單", createdAt: at(0), platform: "蝦皮",
    orderNumbers: ["ORDER-" + transactionNo, "ALT-" + transactionNo],
    platformOrderNumbers: ["SHOP-" + transactionNo, "PLATFORM-" + transactionNo],
    printableOrderNumbers: [number], totalQuantity: 3, totalAmount: 39, items,
    printableOrders: [{ number, subOrderNo: "0350000" + transactionNo, totalQuantity: 3, subtotalAmount: 39, items }],
    lastSeenAt: at(0), recipientName: "must-not-be-stored",
  };
}
async function expectSuccess(f, orders, minute = 0) {
  const result = await f.push(orders, minute);
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal(result.data.receivedOrderCount, orders.length);
  assert.equal(result.data.orderCount, orders.length);
  assert.equal(result.data.incompleteOrderCount, 0);
  return result.data;
}
async function query(f, alias, target) {
  const result = await f.post("/erp-orders/query", { query: alias }, target);
  assert.equal(result.status, 200, JSON.stringify(result.data));
  return result.data.order;
}

async function delta(f, { orders = [], removed = [], expected, base = at(0), updatedAt = at(10), target = f.object }) {
  const metadata = { updatedAt, retentionDays: 90, baseUpdatedAt: base, expectedOrderCount: expected, deletedTransactionNos: removed };
  const lines = [JSON.stringify(metadata).slice(0, -1) + ',"orders":[', ...orders.map((order, index) => (index ? "," : "") + JSON.stringify(order)), "]}"];
  const response = await target.fetch(new Request("https://local/erp-orders/sync", {
    method: "POST",
    headers: { "Content-Type": lineOrderContentType, "Content-Encoding": "gzip", [orderSyncModeHeader]: "delta" },
    body: gzipSync(lines.join("\n")),
  }));
  return { status: response.status, data: await response.json() };
}

test("gzip deltas update touched order and index buckets with the same contents as a fresh full sync", async () => {
  const f = fixture(), full = fixture();
  const existing = Array.from({ length: 600 }, (_, index) => order(index));
  await expectSuccess(f, existing);
  const updated = { ...existing[0], status: "可出貨", platformOrderNumbers: ["UPDATED-10760000"] };
  const added = order(602);
  const next = await delta(f, { orders: [updated, added], removed: [existing[1].transactionNo], expected: 600 });
  assert.equal(next.status, 200, JSON.stringify(next.data));
  assert.equal(next.data.syncMode, "delta");
  assert.equal(next.data.orderCount, 600);
  assert.equal(next.data.receivedOrderCount, 2);
  assert.equal(next.data.incompleteOrderCount, 0);
  assert.ok(next.data.syncStats.writtenBlocks < 30, JSON.stringify(next.data.syncStats));

  await expectSuccess(full, [updated, ...existing.slice(2), added], 10);
  const [merged, rebuilt] = await Promise.all([f.active(), full.active()]);
  for (const field of ["orderCount", "aliasCount", "skuStatusEntryCount", "updatedAt"]) assert.equal(merged[field], rebuilt[field]);
  for (const alias of ["SHOP-10760000", "UPDATED-10760000", existing[1].printableOrderNumbers[0], existing[52].printableOrderNumbers[0], added.printableOrderNumbers[0]]) {
    assert.deepEqual(await query(f, alias), await query(full, alias), alias);
  }
  for (const status of ["新訂單", "可出貨"]) {
    const results = await Promise.all([f, full].map(fixture => fixture.post("/erp-orders/query-sku-status", { sku: "A817", status })));
    assert.deepEqual(results[0].data.orders, results[1].data.orders);
    assert.equal(results[0].data.totalCount, results[1].data.totalCount);
  }

  const replayed = await delta(f, { orders: [updated, added], removed: [existing[1].transactionNo], expected: 600 });
  assert.equal(replayed.status, 409);
  assert.equal(replayed.data.error, "ORDER_BASE_MISMATCH");
  f.calls.length = 0;
  const heartbeat = await delta(f, { expected: 600, base: at(10), updatedAt: at(20) });
  assert.equal(heartbeat.status, 200);
  assert.equal(heartbeat.data.receivedOrderCount, 0);
  assert.equal(heartbeat.data.updatedAt, at(20));
  assert.equal(heartbeat.data.unchanged, true);
  assert.deepEqual(f.calls, [["put", "erp-order-active"]]);
});

test("delta preflight and storage failures preserve the old generation and allow retry", async () => {
  const f = fixture(), first = order(1), second = order(2);
  await expectSuccess(f, [first]);
  const before = await f.active();
  const args = { orders: [second], expected: 2 };
  for (const [changes, error, status] of [
    [{ expected: 1 }, "ORDER_BASE_MISMATCH", 409],
    [{ removed: [second.transactionNo] }, "INVALID_ORDER_DELTA", 400],
    [{ orders: [{ ...second, itemsTruncated: true }] }, "INCOMPLETE_ORDER_DATA", 422],
    [{ orders: [{ ...second, platformOrderNumbers: first.platformOrderNumbers }] }, "ORDER_ALIAS_COLLISION", 409],
  ]) {
    f.calls.length = 0;
    const rejected = await delta(f, { ...args, ...changes });
    assert.equal(rejected.status, status, JSON.stringify(rejected.data));
    assert.equal(rejected.data.error, error);
    assert.deepEqual(f.calls, []);
  }
  f.faults.put = key => key === "erp-order-active" && quota;
  const failed = await delta(f, args);
  assert.equal(failed.status, 429, JSON.stringify(failed.data));
  assert.equal((await f.active()).version, before.version);
  assert.equal(await query(f, second.transactionNo), null);
  f.faults.put = null;
  assert.equal((await delta(f, args)).status, 200);
  assert.equal((await query(f, second.transactionNo)).transactionNo, second.transactionNo);
});

test("two publishers observing the same base cannot patch over each other", async () => {
  const f = fixture(), first = order(1), second = order(2), third = order(3);
  await expectSuccess(f, [first]);
  const other = new LineActivation({ storage: f.storage }, f.env);
  const results = await Promise.all([
    delta(f, { orders: [second], expected: 2 }),
    delta(f, { orders: [third], expected: 2, updatedAt: at(20), target: other }),
  ]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  assert.equal(results.find(result => result.status === 409).data.error, "ORDER_BASE_MISMATCH");
  assert.equal((await f.active()).orderCount, 2);
  const orders = await Promise.all([query(f, second.transactionNo), query(f, third.transactionNo)]);
  assert.equal(orders.filter(Boolean).length, 1);
});

test("v3 stores every field and alias, supports SKU/printable queries, and removes PII", async () => {
  const f = fixture(), source = order(1);
  const ack = await expectSuccess(f, [source]);
  assert.equal(ack.orderStorageFormat, 3);
  const meta = await f.active(); assert.equal(meta.retentionDays, 90); assert.equal(meta.indexFormat, 3);
  for (const alias of [source.transactionNo, ...source.orderNumbers, ...source.platformOrderNumbers, ...source.printableOrderNumbers]) {
    const result = await query(f, alias);
    assert.equal(result.transactionNo, source.transactionNo);
    for (const field of ["platform", "status", "createdAt", "totalAmount", "totalQuantity"]) assert.equal(result[field], source[field]);
    assert.deepEqual(result.items, source.items);
    assert.equal(result.printableOrders[0].number, source.printableOrders[0].number);
    assert.deepEqual(result.printableOrders[0].items, source.items);
    assert.equal(result.recipientName, undefined); assert.equal(result.lastSeenAt, undefined);
  }
  for (const sku of ["A817", "A817-01", "A817-02"]) {
    const result = await f.post("/erp-orders/query-sku-status", { sku, status: "新訂單" });
    assert.equal(result.status, 200, JSON.stringify(result.data));
    assert.equal(result.data.totalCount, 1); assert.equal(result.data.orders[0].number, source.printableOrderNumbers[0]);
  }
});

test("permuted transaction records and changed retention timestamps are a heartbeat with zero block writes", async () => {
  const f = fixture(), orders = [order(1), order(2)];
  await expectSuccess(f, orders); const before = await f.active(); f.calls.length = 0;
  const shuffled = [...orders].reverse().map(value => ({ ...value, lastSeenAt: at(10) }));
  const ack = await expectSuccess(f, shuffled, 10);
  assert.equal(ack.unchanged, true); assert.equal(ack.syncStats.writtenBlocks, 0);
  assert.equal((await f.active()).version, before.version);
  assert.deepEqual(f.calls, [["put", "erp-order-active"]]);
});

test("oldest removal and append affect bounded groups and preserve all surviving lookups", async () => {
  const f = fixture(), orders = Array.from({ length: 1200 }, (_, index) => order(index));
  await expectSuccess(f, orders);
  const before = await f.active(); const ack = await expectSuccess(f, orders.slice(1), 10);
  assert.ok(ack.syncStats.writtenBlocks < 25, JSON.stringify(ack.syncStats));
  assert.equal(await query(f, orders[0].transactionNo), null);
  const after = await f.active(); let reused = 0;
  for (const [slot, ref] of Object.entries(after.blockRefs)) if (before.blockRefs[slot]?.key === ref.key) reused++;
  assert.ok(reused > 200);
  for (const index of [1, 300, 1199]) assert.equal((await query(f, orders[index].platformOrderNumbers[0])).transactionNo, orders[index].transactionNo);
  const appended = await expectSuccess(f, [...orders.slice(1), order(2000)], 20);
  assert.ok(appended.syncStats.writtenBlocks < 25, JSON.stringify(appended.syncStats));
});

test("legacy readers remain available before migration; rollback reads v3 without rewriting it or refreshing time", async () => {
  const f = fixture(false), orders = [order(1), order(2)];
  await expectSuccess(f, orders);
  assert.equal((await f.active()).orderStorageFormat, undefined);
  f.env.ERP_ORDER_STABLE_STORAGE = "true";
  assert.equal((await query(f, orders[0].transactionNo)).totalAmount, 39);
  await expectSuccess(f, orders, 10);
  const migrated = await f.active(); assert.equal(migrated.previousSnapshot.indexFormat, 2);
  const rollback = new LineActivation({ storage: f.storage }, { ERP_ORDER_STABLE_STORAGE: "false" });
  assert.equal((await query(f, orders[1].printableOrderNumbers[0], rollback)).transactionNo, orders[1].transactionNo);
  f.calls.length = 0;
  const rejected = await f.post("/erp-orders/sync", { orders, updatedAt: at(20), retentionDays: 90 }, rollback);
  assert.equal(rejected.status, 503); assert.equal(rejected.data.error, "STABLE_ORDER_WRITER_DISABLED");
  assert.deepEqual(f.calls, []); assert.equal((await f.active()).updatedAt, at(10));
});

test("stable source timestamps cannot be invented or moved backwards and retention remains ninety days", async () => {
  const f = fixture(), orders = [order(1)]; await expectSuccess(f, orders, 10);
  const before = await f.active(); f.calls.length = 0;
  for (const [extra, status] of [[{}, 400], [{ updatedAt: at(0) }, 409], [{ updatedAt: new Date(Date.now() + 86400000).toISOString() }, 400], [{ updatedAt: at(20), retentionDays: 30 }, 400]]) {
    const result = await f.post("/erp-orders/sync", { orders, ...extra });
    assert.equal(result.status, status, JSON.stringify(result));
  }
  assert.equal((await f.active()).version, before.version); assert.equal((await f.active()).updatedAt, before.updatedAt);
  assert.deepEqual(f.calls, []);
});

test("staging and active failures keep the previous complete snapshot; only exact DO quota maps to 429", async () => {
  for (const [message, status] of [[quota, 429], ["CPU time limit exceeded", 503], ["Your account has exceeded D1's free tier daily row write limit.", 503], ["generic write failure", 503]]) {
    for (const activeFault of [false, true]) {
      const f = fixture(), orders = [order(1)]; await expectSuccess(f, orders);
      const before = await f.active();
      f.faults.put = key => activeFault ? key === "erp-order-active" && message : key.includes(":block:") && message;
      const result = await f.push([...orders, order(2)], 10);
      assert.equal(result.status, status, JSON.stringify(result));
      assert.equal((await f.active()).version, before.version);
      assert.equal((await query(f, orders[0].transactionNo)).totalQuantity, 3);
      assert.equal(await query(f, order(2).transactionNo), null);
    }
  }
});

test("post-publication cleanup quota failure is a successful ACK with a retryable cleanup queue", async () => {
  const f = fixture(); await expectSuccess(f, [order(1)]); await expectSuccess(f, [order(2)], 10);
  f.faults.delete = () => quota;
  const ack = await expectSuccess(f, [order(3)], 20);
  assert.ok(ack.syncStats.cleanupFailed > 0);
  assert.equal((await query(f, order(3).transactionNo)).totalQuantity, 3);
});

test("local bucket splitting and a very popular SKU never discard entries or remerge split buckets", async () => {
  const make = index => ({ transactionNo: String(10760000 + index), aliases: [String(10760000 + index)], status: "new", items: [{ sku: "HOT", name: "X".repeat(220) }] });
  const orders = Array.from({ length: 1800 }, (_, index) => make(index));
  const options = { limitBytes: 1024, skuStatuses: ["new"], skuKeys: sku => [sku], skuIndexKey: (status, sku) => status + ":" + sku };
  const built = buildStableOrderTables(orders, null, options);
  assert.ok(built.metadata.orderStableSplits.sku.length > 0);
  const values = new Map(), blockRefs = {};
  for (const block of built.blocks) {
    assert.ok(new TextEncoder().encode(JSON.stringify(block.value)).byteLength <= 1024);
    values.set(block.slot, block.value); blockRefs[block.slot] = { key: block.slot };
  }
  const metadata = { ...built.metadata, blockRefs };
  const ids = await readStableSkuTransactions({ get: async key => values.get(key) }, metadata, "new:HOT");
  assert.deepEqual(ids.sort(), orders.map(value => value.transactionNo).sort());
  const shrunk = buildStableOrderTables([orders[0]], metadata, options);
  assert.deepEqual(shrunk.metadata.orderStableSplits, metadata.orderStableSplits);
  const previous = new Map(built.blocks.map(block => [block.slot, block.value]));
  const grown = buildStableOrderTables([...orders, make(5000)], metadata, options);
  let changed = 0;
  for (const block of grown.blocks) if (await snapshotValueHash(block.value) !== await snapshotValueHash(previous.get(block.slot) || {})) changed++;
  assert.ok(changed < 30, String(changed));
});

test("oversized individual orders and alias collisions fail before storage changes", async () => {
  const f = fixture(); await expectSuccess(f, [order(1)]); const before = await f.active();
  const huge = order(2);
  huge.items = Array.from({ length: 100 }, (_, index) => ({ sku: "B" + index, name: "字".repeat(240), style: "款".repeat(120), warehouseArea: "位".repeat(160), quantity: 1, unitPrice: 1 }));
  f.calls.length = 0;
  const oversized = await f.push([order(1), huge], 10); assert.equal(oversized.status, 413);
  const collision = order(2); collision.platformOrderNumbers = order(1).platformOrderNumbers;
  const duplicate = await f.push([order(1), collision], 10); assert.equal(duplicate.status, 409);
  assert.deepEqual(f.calls, []); assert.equal((await f.active()).version, before.version);
});

test("warehouse storage and public forwarding expose exact DO quota only", async () => {
  for (const message of [quota, "CPU time limit exceeded", "generic failure"]) {
    const f = fixture(); f.faults.put = () => message;
    const result = await f.post("/warehouse-locations/sync", { updatedAt: at(0), items: [{ sku: "A817", name: "測試", available: 1 }] });
    assert.equal(result.status, message === quota ? 429 : 503);
    for (const path of ["/erp/orders/push", "/erp/locations/push"]) {
      const env = { ERP_SYNC_TOKEN: "fixture", LINE_ACTIVATION: { idFromName: name => name, get: () => ({ fetch: async () => { throw new Error(message); } }) } };
      const execute = () => worker.fetch(new Request("https://local" + path, { method: "POST", headers: { "X-Erp-Sync-Token": "fixture" }, body: JSON.stringify({ orders: [order(1)], items: [] }) }), env);
      if (message === quota) {
        const response = await execute(); assert.equal(response.status, 429);
        assert.equal((await response.json()).error, "CF_DO_ROW_WRITE_LIMIT");
      } else await assert.rejects(execute(), error => error.message === message);
    }
  }
});

test("fixed hashing distributes sequential transactions instead of concentrating adjacent IDs", () => {
  const counts = new Map();
  for (let index = 0; index < 24000; index++) {
    const prefix = orderStableHash(String(10760000 + index)).slice(0, 2);
    counts.set(prefix, (counts.get(prefix) || 0) + 1);
  }
  assert.equal(counts.size, 256); assert.ok(Math.max(...counts.values()) < 150);
});

test("v1 direct-key snapshots survive migration as a fully readable fallback", async () => {
  const f = fixture(), source = order(1), version = "legacy-v1";
  const bucket = warehouseLocationBucket(source.transactionNo, 128);
  f.values.set("erp-order-active", { version, updatedAt: at(0), orderCount: 1, aliasCount: 1, chunkCount: 1, aliasBucketCount: 128 });
  f.values.set(`erp-order:${version}:0`, { [source.transactionNo]: source });
  f.values.set(`erp-order-alias:${version}:${bucket}`, { [source.transactionNo]: { transactionNo: source.transactionNo, chunkIndex: 0 } });
  assert.equal((await query(f, source.transactionNo)).transactionNo, source.transactionNo);
  await expectSuccess(f, [source, order(2)], 10);
  const migrated = await f.active(); assert.equal(migrated.orderStorageFormat, 3);
  assert.equal(migrated.previousSnapshot.version, version);
  f.values.set("erp-order-active", migrated.previousSnapshot);
  assert.equal((await query(f, source.transactionNo)).transactionNo, source.transactionNo);
});

test("popular-SKU pagination and all row fields equal the v2 reader for every supported status", async () => {
  const legacy = fixture(false), stable = fixture(true);
  const statuses = ["新訂單", "可出貨", "出貨中"];
  const orders = Array.from({ length: 120 }, (_, index) => ({ ...order(index), status: statuses[index % statuses.length], createdAt: at(index % 12) }));
  await expectSuccess(legacy, orders); await expectSuccess(stable, orders);
  for (const status of statuses) for (const page of [1, 2, 4, 999]) {
    const body = { sku: "A817", status, page };
    const old = await legacy.post("/erp-orders/query-sku-status", body);
    const current = await stable.post("/erp-orders/query-sku-status", body);
    assert.equal(current.status, old.status);
    const { metadata: ignoredOld, ...oldData } = old.data;
    const { metadata: ignoredCurrent, ...currentData } = current.data;
    assert.deepEqual(currentData, oldData);
  }
});

test("missing stable data, alias and SKU buckets fail closed rather than claim an empty result", async () => {
  for (const table of ["orders", "aliases", "sku"]) {
    const f = fixture(), source = order(1); await expectSuccess(f, [source]);
    const metadata = await f.active();
    const [slot, ref] = Object.entries(metadata.blockRefs).find(([slot]) => slot.startsWith(`erp-order-v3:${table}:`));
    assert.ok(slot); f.values.delete(ref.key);
    const result = table === "sku"
      ? await f.post("/erp-orders/query-sku-status", { sku: "A817", status: "新訂單" })
      : await f.post("/erp-orders/query", { query: source.transactionNo });
    // One transaction's aliases may reside in several buckets. Query whichever
    // deleted bucket contains this identifier to exercise the missing reference.
    if (table === "aliases" && result.status === 200) {
      const aliases = [source.transactionNo, ...source.orderNumbers, ...source.platformOrderNumbers, ...source.printableOrderNumbers];
      const results = await Promise.all(aliases.map(query => f.post("/erp-orders/query", { query })));
      assert.ok(results.some(value => value.status === 503));
    } else if (table === "sku" && result.status === 200) {
      const results = await Promise.all(["A817", "A817-01", "A817-02"].map(sku => f.post("/erp-orders/query-sku-status", { sku, status: "新訂單" })));
      assert.ok(results.some(value => value.status === 503));
    } else assert.equal(result.status, 503, JSON.stringify(result));
  }
});
