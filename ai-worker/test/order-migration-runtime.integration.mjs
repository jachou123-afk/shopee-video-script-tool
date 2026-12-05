import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { createRequire } from "node:module";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { createGzip, gzipSync } from "node:zlib";

const require = createRequire(process.env.WORKER_TEST_NODE_MODULES
  ? join(process.env.WORKER_TEST_NODE_MODULES, "package.json") : import.meta.url);
const { Miniflare, convertV4MiniflareOptions } = require("miniflare");
const { build } = require("esbuild");
const fixtureOrders = 24_000;
const tenant = "line-schedule:global-v1";
const fixtureSecret = "local-integration-secret";
const fixtureSyncToken = "local-integration-sync";
const fixtureUser = "U-stable-order-integration";

function makeOrder(index) {
  const transactionNo = String(10800000 + index);
  const printableNumber = "0350000-" + transactionNo;
  const orderNo = "ORDER-" + transactionNo;
  const subOrderNo = "0350000" + transactionNo;
  const items = [0, 1].map((variant) => ({
    orderNo, subOrderNo, sku: `QA${index % 40 + 100}-0${variant + 1}`,
    name: "整合測試商品".repeat(20), style: "顏色".repeat(10) + variant,
    quantity: variant + 1, unitPrice: 12.5 + variant,
    subtotalAmount: (variant + 1) * (12.5 + variant), warehouseArea: "02-L09-03/T2",
  }));
  return {
    transactionNo, status: "新訂單", platform: "蝦皮", orderNumbers: [orderNo],
    platformOrderNumbers: ["SHOP-" + transactionNo], printableOrderNumbers: [printableNumber],
    totalQuantity: 3, totalAmount: 39.5, items,
    printableOrders: [{ number: printableNumber, subOrderNo, totalQuantity: 3, subtotalAmount: 39.5, items }],
  };
}

function payload(first, total, time) {
  let next = first;
  let started = false;
  const encoder = new TextEncoder();
  return new ReadableStream({ pull(controller) {
    if (!started) {
      started = true;
      controller.enqueue(encoder.encode('{"orders":['));
    } else if (next < total) {
      const page = [];
      const end = Math.min(total, next + 16);
      for (; next < end; next++) page.push((next === first ? "" : ",") + JSON.stringify(makeOrder(next)));
      controller.enqueue(encoder.encode(page.join("")));
    } else {
      controller.enqueue(encoder.encode(`],"retentionDays":90,"updatedAt":${JSON.stringify(time)}}`));
      controller.close();
    }
  } });
}

function* fullOrders(first, total) {
  for (let index = first; index < total; index++) yield makeOrder(index);
}

function* framedPayload(metadata, orders) {
  yield JSON.stringify(metadata).slice(0, -1) + ',"orders":[\n';
  let first = true;
  for (const order of orders) {
    yield (first ? "" : ",") + JSON.stringify(order) + "\n";
    first = false;
  }
  yield "]}";
}

function compressedHeaders(mode) {
  return {
    "X-Erp-Sync-Token": fixtureSyncToken,
    "X-Erp-Order-Sync-Mode": mode,
    "Content-Type": "application/json; profile=erp-order-lines-v1",
    "Content-Encoding": "gzip",
  };
}

async function readAllOrders(mf) {
  const response = await mf.dispatchFetch("http://local/integration/orders");
  assert.equal(response.status, 200);
  let buffered = "";
  const hashes = new Map();
  const decoder = new TextDecoder();
  for await (const piece of response.body) {
    buffered += decoder.decode(piece, { stream: true });
    const lines = buffered.split("\n");
    buffered = lines.pop();
    for (const line of lines) {
      for (const order of JSON.parse(line)) {
        assert.ok(!hashes.has(order.transactionNo), `duplicate order ${order.transactionNo}`);
        assert.equal(order.items.length, 2);
        assert.equal(order.printableOrders.length, 1);
        assert.deepEqual(order.printableOrders[0].items, order.items);
        assert.equal(order.totalQuantity, 3);
        assert.equal(order.totalAmount, 39.5);
        assert.equal(order.retentionDays, undefined);
        hashes.set(order.transactionNo, createHash("sha256").update(JSON.stringify(order)).digest("hex"));
      }
    }
  }
  assert.equal(buffered + decoder.decode(), "", "partial dump line");
  return hashes;
}

function assertSameOrders(actual, expected) {
  assert.equal(actual.size, expected.size, "retained transaction count changed");
  for (const [transactionNo, digest] of expected) {
    assert.ok(actual.get(transactionNo) === digest, `missing or changed fixture order ${transactionNo}`);
  }
}

test("full Worker migrates every retained order and serves signed LINE lookups in both storage formats", { timeout: 240_000 }, async (t) => {
  const bundle = await build({
    stdin: { contents: `import worker, { LineActivation as Actual } from "./src/index.js";
      import { loadSnapshot } from "./src/snapshot-blocks.js";
      export class LineActivation extends Actual {
        async fetch(request) {
          const path = new URL(request.url).pathname;
          if (path === "/integration/flag") {
            const { enabled } = await request.json();
            await this.storage.put("integration-stable-writer", enabled);
            return new Response("OK");
          }
          if (path === "/erp-orders/sync") {
            const enabled = await this.storage.get("integration-stable-writer");
            this.env = { ...this.env, ERP_ORDER_STABLE_STORAGE: enabled ? "true" : "false" };
          }
          if (path !== "/integration/orders") return super.fetch(request);
          const metadata = await loadSnapshot(this.storage, await this.storage.get("erp-order-active"));
          if (!metadata?.orderCount) return new Response("No active snapshot", { status: 404 });
          const orderPrefix = metadata.orderStorageFormat === 3 ? "erp-order-v3:orders:" : "erp-order:";
          const orderRefs = Object.entries(metadata.blockRefs).filter(([slot]) => slot.startsWith(orderPrefix));
          const encoder = new TextEncoder();
          const storage = this.storage;
          let next = 0;
          return new Response(new ReadableStream({ async pull(controller) {
            if (next >= orderRefs.length) { controller.close(); return; }
            const value = await storage.get(orderRefs[next++][1].key);
            controller.enqueue(encoder.encode(JSON.stringify(Object.values(value)) + "\\n"));
          } }));
        }
      }
      export default { fetch(request, env, ctx) {
        if (new URL(request.url).pathname.startsWith("/integration/")) {
          const actor = env.LINE_ACTIVATION.get(env.LINE_ACTIVATION.idFromName(${JSON.stringify(tenant)}));
          return actor.fetch(request);
        }
        return worker.fetch(request, env, ctx);
      } };`, resolveDir: process.cwd() },
    bundle: true, write: false, format: "esm", platform: "browser", target: "es2022",
  });
  const pendingReplies = new Map();
  const unexpectedRequests = [];
  const options = {
    name: "erp-order-migration-test", modules: true, script: bundle.outputFiles[0].text,
    compatibilityDate: "2026-07-14", durableObjects: { LINE_ACTIVATION: { className: "LineActivation", useSQLite: true } },
    bindings: {
      ERP_SYNC_TOKEN: fixtureSyncToken, SHOPEE_READER_TOKEN: "local-reader",
      LINE_CHANNEL_SECRET: fixtureSecret, LINE_CHANNEL_ACCESS_TOKEN: "local-line-token",
      LINE_ORDER_ALLOWED_USER_IDS: fixtureUser,
    },
    async outboundService(request) {
      if (request.url !== "https://api.line.me/v2/bot/message/reply" || request.method !== "POST") {
        unexpectedRequests.push(request.url);
        return new Response("Unexpected test request", { status: 502 });
      }
      const response = await request.json();
      const receive = pendingReplies.get(response.replyToken);
      if (!receive) {
        unexpectedRequests.push(`Unexpected reply: ${response.replyToken}`);
        return new Response("Unexpected test reply", { status: 502 });
      }
      pendingReplies.delete(response.replyToken);
      receive(response);
      return Response.json({});
    },
  };
  const mf = new Miniflare(convertV4MiniflareOptions ? convertV4MiniflareOptions(options) : options);
  t.after(() => mf.dispose());
  const seedTime = Date.now() - 60_000;
  const uploadMs = [];
  const sourceTime = tick => new Date(seedTime + tick).toISOString();
  const push = async (first, tick, compressed = false) => {
    const start = performance.now();
    const headers = compressed ? compressedHeaders("full") : { "X-Erp-Sync-Token": fixtureSyncToken };
    const body = compressed
      ? Readable.toWeb(Readable.from(framedPayload({ updatedAt: sourceTime(tick), retentionDays: 90 }, fullOrders(first, fixtureOrders))).pipe(createGzip()))
      : payload(first, fixtureOrders, sourceTime(tick));
    const response = await mf.dispatchFetch("http://local/erp/orders/push", {
      method: "POST", headers, body, duplex: "half",
    });
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data));
    assert.equal(data.orderCount, fixtureOrders - first);
    assert.equal(data.receivedOrderCount, fixtureOrders - first);
    assert.equal(data.incompleteOrderCount, 0);
    if (compressed) assert.equal(data.syncMode, "full");
    uploadMs.push(Math.round(performance.now() - start));
    return data;
  };
  const pushDelta = async ({ base, tick, removed = [], corrupt = false }) => {
    const metadata = { updatedAt: sourceTime(tick), retentionDays: 90, baseUpdatedAt: sourceTime(base),
      expectedOrderCount: fixtureOrders - 1, deletedTransactionNos: removed };
    const body = gzipSync([...framedPayload(metadata, [])].join(""));
    if (corrupt) body[body.length - 8] ^= 0xff;
    const response = await mf.dispatchFetch("http://local/erp/orders/push", {
      method: "POST", headers: compressedHeaders("delta"), body,
    });
    return { status: response.status, data: await response.json() };
  };
  const flag = async (enabled) => {
    const response = await mf.dispatchFetch("http://local/integration/flag", {
      method: "POST", body: JSON.stringify({ enabled }),
    });
    assert.equal(response.status, 200);
  };
  const webhook = async (event, replyToken, user = fixtureUser) => {
    let timer;
    const replyReceived = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`Mock LINE reply did not arrive: ${replyToken}`)), 10_000);
      pendingReplies.set(replyToken, (response) => {
        clearTimeout(timer);
        resolve(response);
      });
    });
    const body = JSON.stringify({ events: [{ ...event, replyToken, timestamp: Date.now(),
      source: { type: "user", userId: user } }] });
    const signature = createHmac("sha256", fixtureSecret).update(body).digest("base64");
    const [, result] = await Promise.all([
      mf.dispatchFetch("http://local/line/webhook", { method: "POST", body, headers: { "X-Line-Signature": signature } })
        .then((response) => assert.equal(response.status, 200)),
      replyReceived,
    ]);
    assert.equal(result.replyToken, replyToken);
    return result.messages[0];
  };
  const text = (value, replyToken, user) => webhook({ type: "message", message: { type: "text", text: value } }, replyToken, user);
  const press = (message, label, token) => {
    const action = message.quickReply?.items.find(({ action }) => action.label === label)?.action;
    assert.ok(action, `missing LINE action ${label}`);
    return webhook({ type: "postback", postback: { data: action.data } }, token);
  };
  const survivor = makeOrder(fixtureOrders - 1);
  const printable = survivor.printableOrderNumbers[0];
  await push(0, 0);
  const baseline = await readAllOrders(mf);
  assert.equal(baseline.size, fixtureOrders);
  for (let i = 0; i < fixtureOrders; i++) assert.ok(baseline.has(makeOrder(i).transactionNo));
  const oldLine = (await text(printable, "old-exact")).text;
  assert.match(oldLine, new RegExp(printable));
  assert.match(oldLine, /整合測試商品/);
  await flag(true);
  const migrated = await push(0, 1_000, true);
  assert.equal(migrated.orderStorageFormat, 3);
  assertSameOrders(await readAllOrders(mf), baseline);
  const newLine = (await text(printable, "new-exact")).text;
  assert.equal(newLine.replace(/ERP 更新：.*/u, ""), oldLine.replace(/ERP 更新：.*/u, ""));
  const denied = await text(printable, "unauthorized", "U-unapproved-test");
  assert.match(denied.text, /只限已授權/);
  const sku = survivor.items[0].sku;
  const skuMenu = await text(sku, "sku-menu");
  const states = await press(skuMenu, "查訂單", "sku-order");
  const found = await press(states, "新訂單", "sku-new");
  assert.match(found.text, new RegExp(`${sku}｜新訂單`, "u"));
  assert.match(found.text, /0350000-\d{8}/u);
  const deletion = { base: 1_000, tick: 2_000, removed: [makeOrder(0).transactionNo] };
  const corrupt = await pushDelta({ ...deletion, corrupt: true });
  assert.equal(corrupt.status, 400, JSON.stringify(corrupt.data));
  const { status: deltaStatus, data: updated } = await pushDelta(deletion);
  assert.equal(deltaStatus, 200, JSON.stringify(updated));
  assert.equal(updated.syncMode, "delta");
  assert.equal(updated.orderCount, fixtureOrders - 1);
  assert.equal(updated.receivedOrderCount, 0);
  assert.ok(updated.syncStats.writtenBlocks < 60, JSON.stringify(updated.syncStats));
  const replayed = await pushDelta(deletion);
  assert.equal(replayed.status, 409);
  assert.equal(replayed.data.error, "ORDER_BASE_MISMATCH");
  const heartbeat = await pushDelta({ base: 2_000, tick: 4_000 });
  assert.equal(heartbeat.status, 200, JSON.stringify(heartbeat.data));
  assert.equal(heartbeat.data.syncStats.writtenBlocks, 0);
  assert.equal(heartbeat.data.updatedAt, sourceTime(4_000));
  baseline.delete(makeOrder(0).transactionNo);
  assertSameOrders(await readAllOrders(mf), baseline);
  assert.match((await text(makeOrder(0).printableOrderNumbers[0], "expired-exact")).text, /查無訂單/u);
  assert.match((await text(printable, "delta-surviving-exact")).text, new RegExp(printable));
  const deltaMenu = await text(sku, "delta-sku-menu");
  const deltaStates = await press(deltaMenu, "查訂單", "delta-sku-order");
  assert.match((await press(deltaStates, "新訂單", "delta-sku-status")).text, new RegExp(`${sku}｜新訂單`, "u"));
  await flag(false);
  assert.match((await text(printable, "compatible-reader")).text, new RegExp(printable));
  const blocked = await mf.dispatchFetch("http://local/erp/orders/push", {
    method: "POST", headers: { "X-Erp-Sync-Token": fixtureSyncToken },
    body: JSON.stringify({ updatedAt: new Date(seedTime + 3_000).toISOString(), retentionDays: 90, orders: [survivor] }),
  });
  assert.equal(blocked.status, 503);
  assert.equal((await blocked.json()).error, "STABLE_ORDER_WRITER_DISABLED");
  const status = await mf.dispatchFetch("http://local/erp/orders/status", { headers: { "X-Erp-Sync-Token": fixtureSyncToken } });
  assert.equal(status.status, 200);
  const evaluated = await status.json();
  assert.equal(evaluated.orderCount, fixtureOrders - 1);
  assert.equal(evaluated.retentionDays, 90);
  assert.deepEqual(unexpectedRequests, []);
  assert.equal(pendingReplies.size, 0);
  console.log(JSON.stringify({ fixtureOrders, retained: baseline.size,
    migrationBlocks: migrated.syncStats.writtenBlocks,
    changedBlocksAfterExpiry: updated.syncStats.writtenBlocks,
    deletedBlocksAfterExpiry: updated.syncStats.deletedBlocks, uploadMs }));
});
