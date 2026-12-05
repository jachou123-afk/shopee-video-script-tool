// Stable, bounded order/index buckets. A split affects only one hash prefix;
// retained split decisions prevent later shrinkage from merging unrelated data.
import { OrderStreamError } from "./order-stream.js";

const encoder = new TextEncoder();
const baseDepth = 8;
const tables = ["orders", "aliases", "sku"];
const slotPrefix = "erp-order-v3:";
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

export function orderStableHash(value) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  // Avalanche the high bits as well as the low bits used by the old indexes.
  hash ^= hash >>> 16; hash = Math.imul(hash, 0x7feb352d);
  hash ^= hash >>> 15; hash = Math.imul(hash, 0x846ca68b);
  return ((hash ^ (hash >>> 16)) >>> 0).toString(16).padStart(8, "0");
}

function route(key, table) {
  const bits = value => Number.parseInt(orderStableHash(value), 16).toString(2).padStart(32, "0");
  if (table !== "sku") return bits(key);
  const separator = key.indexOf("\0");
  if (separator < 1) throw new Error("UNSAFE_STABLE_ORDER_INDEX");
  return bits(key.slice(0, separator)).slice(0, baseDepth) + bits(key.slice(separator + 1));
}

function routeCharacter(key, hash, depth) {
  if (depth < hash.length) return hash[depth];
  // Prefix-free UTF-16 bits disambiguate even a deliberate hash collision:
  // each character starts with 1 and the end of a key starts with 0.
  const offset = depth - hash.length;
  const character = Math.floor(offset / 17), bit = offset % 17;
  if (character >= key.length) return "0";
  return bit === 0 ? "1" : String((key.charCodeAt(character) >>> (16 - bit)) & 1);
}

function splitSet(metadata, table) {
  const raw = metadata?.orderStorageFormat === 3 ? metadata.orderStableSplits?.[table] : [];
  if (!Array.isArray(raw) || raw.length > 20000) throw new Error("UNSAFE_STABLE_ORDER_ROUTING");
  const result = new Set();
  for (const prefix of raw) {
    if (typeof prefix !== "string" || prefix.length < baseDepth || prefix.length > 8192
        || !/^[01]+$/.test(prefix) || result.has(prefix)) throw new Error("UNSAFE_STABLE_ORDER_ROUTING");
    result.add(prefix);
  }
  for (const prefix of result) {
    if (prefix.length > baseDepth && !result.has(prefix.slice(0, -1))) throw new Error("UNSAFE_STABLE_ORDER_ROUTING");
  }
  return result;
}

function leafPrefix(key, table, splits) {
  const hash = route(key, table);
  let prefix = hash.slice(0, baseDepth);
  while (splits.has(prefix)) {
    if (prefix.length >= 8192) throw new Error("UNSAFE_STABLE_ORDER_ROUTING");
    prefix += routeCharacter(key, hash, prefix.length);
  }
  return prefix;
}

function builder(table, previous, limitBytes) {
  const splits = splitSet(previous, table);
  const buckets = new Map();
  function add(key, value) {
    const prefix = leafPrefix(key, table, splits);
    let bucket = buckets.get(prefix);
    if (!bucket) buckets.set(prefix, bucket = { value: Object.create(null), bytes: 2, count: 0 });
    if (own(bucket.value, key)) {
      if (bucket.value[key] !== value) throw new OrderStreamError("ORDER_ALIAS_COLLISION", 409);
      return false;
    }
    // Ordinary order aliases and transaction IDs are ASCII with no JSON escapes.
    // The two pairs of quotes and the colon contribute exactly five bytes.
    const bytes = typeof value === "string" && /^[A-Za-z0-9._/-]+$/.test(key) && /^[A-Za-z0-9._/-]+$/.test(value)
      ? key.length + value.length + 5
      : encoder.encode(JSON.stringify(key) + ":" + JSON.stringify(value)).byteLength;
    if (bytes + 2 > limitBytes) throw new OrderStreamError(
      table === "orders" ? "ORDER_TOO_LARGE" : "ORDER_INDEX_ENTRY_TOO_LARGE", 413,
      { limitBytes, receivedBytes: bytes + 2 },
    );
    bucket.value[key] = value;
    bucket.bytes += bytes + (bucket.count ? 1 : 0);
    bucket.count++;
    if (bucket.bytes > limitBytes) {
      if (prefix.length >= 8192) throw new OrderStreamError("ORDER_INDEX_ENTRY_TOO_LARGE", 413, { limitBytes });
      splits.add(prefix);
      buckets.delete(prefix);
      for (const [nestedKey, nestedValue] of Object.entries(bucket.value)) add(nestedKey, nestedValue);
    }
    return true;
  }
  return { add, splits, buckets };
}

function* orderSkuIndexKeys(order, { skuStatuses, skuKeys, skuIndexKey }) {
  if (!skuStatuses.includes(order.status)) return;
  const skus = new Set([
    ...(order.items || []), ...(order.printableOrders || []).flatMap(printable => printable.items || []),
  ].flatMap(item => skuKeys(item.sku)));
  for (const sku of skus) yield skuIndexKey(order.status, sku) + "\0" + order.transactionNo;
}

export function buildStableOrderTables(orders, previous, options) {
  const { limitBytes = 96 * 1024 } = options;
  const result = Object.fromEntries(tables.map(table => [table, builder(table, previous, limitBytes)]));
  let aliasCount = 0, skuStatusEntryCount = 0;
  for (const order of orders) {
    result.orders.add(order.transactionNo, order);
    for (const alias of order.aliases) if (result.aliases.add(alias, order.transactionNo)) aliasCount++;
    for (const key of orderSkuIndexKeys(order, options)) {
      result.sku.add(key, order.transactionNo);
      skuStatusEntryCount++;
    }
  }
  const blocks = [];
  const counts = {};
  const orderStableSplits = {};
  for (const table of tables) {
    counts[table] = result[table].buckets.size;
    orderStableSplits[table] = [...result[table].splits].sort();
    for (const [prefix, bucket] of result[table].buckets) blocks.push({ slot: slotPrefix + table + ":" + prefix, value: bucket.value });
  }
  return { blocks, metadata: {
    orderStorageFormat: 3, indexFormat: 3, orderStableSplits, orderStableCounts: counts,
    orderCount: orders.length, aliasCount, skuStatusEntryCount,
    chunkCount: counts.orders, aliasBucketCount: 256, skuStatusBucketCount: 256,
  } };
}

async function patchTable(storage, previous, table, removed, upserts, limitBytes) {
  const result = builder(table, previous, limitBytes);
  const groups = new Map();
  for (const key of new Set([...removed.keys(), ...upserts.keys()])) {
    const prefix = leafPrefix(key, table, result.splits);
    if (!groups.has(prefix)) groups.set(prefix, []);
    groups.get(prefix).push(key);
  }
  const previousOrders = new Map();
  const replacedSlots = new Set();
  let entryDelta = 0;
  const entries = [...groups];
  for (let offset = 0; offset < entries.length; offset += 8) {
    await Promise.all(entries.slice(offset, offset + 8).map(async ([prefix, keys]) => {
      const stored = await readBucket(storage, previous, table, prefix);
      const bucket = Object.assign(Object.create(null), stored);
      if (stored) replacedSlots.add(slotPrefix + table + ":" + prefix);
      for (const key of keys) {
        const oldValue = bucket[key];
        if (table === "orders" && own(bucket, key)) {
          if (oldValue?.transactionNo !== key || !Array.isArray(oldValue.aliases)) throw new Error("UNSAFE_STABLE_ORDER_INDEX");
          previousOrders.set(key, oldValue);
        }
        if (removed.has(key)) {
          if (table !== "orders" && oldValue !== removed.get(key)) throw new Error("UNSAFE_STABLE_ORDER_INDEX");
          delete bucket[key];
        }
        if (upserts.has(key)) {
          const value = upserts.get(key);
          if (table !== "orders" && own(bucket, key) && bucket[key] !== value) {
            throw new OrderStreamError("ORDER_ALIAS_COLLISION", 409);
          }
          bucket[key] = value;
        }
      }
      const records = Object.entries(bucket);
      entryDelta += records.length - Object.keys(stored || {}).length;
      for (const [key, value] of records) result.add(key, value);
    }));
  }
  return {
    blocks: [...result.buckets].map(([prefix, bucket]) => ({ slot: slotPrefix + table + ":" + prefix, value: bucket.value })),
    replacedSlots, previousOrders, entryDelta, splits: [...result.splits].sort(),
  };
}

export async function patchStableOrderTables(storage, previous, upserts, deletedIds, options) {
  const { limitBytes = 96 * 1024 } = options;
  const removed = new Map(deletedIds.map(id => [id, undefined]));
  const orders = await patchTable(storage, previous, "orders", removed, upserts, limitBytes);
  const oldAliases = new Map(), oldSku = new Map(), newAliases = new Map(), newSku = new Map();
  for (const order of orders.previousOrders.values()) {
    for (const alias of order.aliases) oldAliases.set(alias, order.transactionNo);
    for (const key of orderSkuIndexKeys(order, options)) oldSku.set(key, order.transactionNo);
  }
  for (const order of upserts.values()) {
    for (const alias of order.aliases) {
      if (newAliases.has(alias) && newAliases.get(alias) !== order.transactionNo) {
        throw new OrderStreamError("ORDER_ALIAS_COLLISION", 409);
      }
      newAliases.set(alias, order.transactionNo);
    }
    for (const key of orderSkuIndexKeys(order, options)) newSku.set(key, order.transactionNo);
  }
  // Unchanged aliases and SKU entries do not need to be read or rehashed.
  for (const [removed, upserts] of [[oldAliases, newAliases], [oldSku, newSku]]) {
    for (const [key, owner] of removed) {
      if (upserts.get(key) === owner) {
        removed.delete(key);
        upserts.delete(key);
      }
    }
  }
  const aliases = await patchTable(storage, previous, "aliases", oldAliases, newAliases, limitBytes);
  const sku = await patchTable(storage, previous, "sku", oldSku, newSku, limitBytes);
  const result = { orders, aliases, sku };
  const blocks = [], replacedSlots = new Set();
  const orderStableSplits = {}, orderStableCounts = {};
  for (const table of tables) {
    const patch = result[table];
    for (const slot of patch.replacedSlots) replacedSlots.add(slot);
    for (const block of patch.blocks) blocks.push(block);
    orderStableSplits[table] = patch.splits;
    orderStableCounts[table] = previous.orderStableCounts[table] - patch.replacedSlots.size + patch.blocks.length;
  }
  return {
    blocks,
    reuseSlots: Object.keys(previous.blockRefs).filter(slot => !replacedSlots.has(slot)),
    metadata: {
      orderStorageFormat: 3, indexFormat: 3, orderStableSplits, orderStableCounts,
      orderCount: previous.orderCount + orders.entryDelta,
      aliasCount: previous.aliasCount + aliases.entryDelta,
      skuStatusEntryCount: previous.skuStatusEntryCount + sku.entryDelta,
      chunkCount: orderStableCounts.orders, aliasBucketCount: 256, skuStatusBucketCount: 256,
    },
  };
}

async function readBucket(storage, metadata, table, prefix) {
  const ref = metadata.blockRefs?.[slotPrefix + table + ":" + prefix];
  if (!ref) return null; // Empty hash buckets are deliberately not materialized.
  const value = await storage.get(ref.key);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("UNSAFE_STABLE_ORDER_INDEX");
  return value;
}

export async function readStableOrder(storage, metadata, transactionNo) {
  const prefix = leafPrefix(transactionNo, "orders", splitSet(metadata, "orders"));
  const bucket = await readBucket(storage, metadata, "orders", prefix);
  return bucket && own(bucket, transactionNo) ? bucket[transactionNo] : null;
}

export async function visitStableOrders(storage, metadata, transactionNos, visit) {
  const splits = splitSet(metadata, "orders");
  const groups = new Map();
  for (const transactionNo of transactionNos) {
    const prefix = leafPrefix(transactionNo, "orders", splits);
    if (!groups.has(prefix)) groups.set(prefix, []);
    groups.get(prefix).push(transactionNo);
  }
  const entries = [...groups];
  for (let offset = 0; offset < entries.length; offset += 8) {
    await Promise.all(entries.slice(offset, offset + 8).map(async ([prefix, ids]) => {
      const bucket = await readBucket(storage, metadata, "orders", prefix);
      for (const transactionNo of ids) visit(transactionNo, bucket && own(bucket, transactionNo) ? bucket[transactionNo] : null);
    }));
  }
}

export async function readStableOrders(storage, metadata, transactionNos) {
  const result = new Map();
  await visitStableOrders(storage, metadata, transactionNos, (transactionNo, order) => result.set(transactionNo, order));
  return result;
}

export async function readStableAlias(storage, metadata, alias) {
  const prefix = leafPrefix(alias, "aliases", splitSet(metadata, "aliases"));
  const bucket = await readBucket(storage, metadata, "aliases", prefix);
  if (!bucket || !own(bucket, alias)) return null;
  const transactionNo = bucket[alias];
  if (typeof transactionNo !== "string" || !/^\d{7,12}$/.test(transactionNo)) throw new Error("UNSAFE_STABLE_ORDER_INDEX");
  return transactionNo;
}

export async function readStableSkuTransactions(storage, metadata, indexKey) {
  splitSet(metadata, "sku");
  const prefix = slotPrefix + "sku:" + Number.parseInt(orderStableHash(indexKey), 16).toString(2).padStart(32, "0").slice(0, baseDepth);
  const keys = Object.keys(metadata.blockRefs || {}).filter(slot => slot.startsWith(prefix));
  const transactions = new Set();
  // Bound concurrent storage reads even for one very popular product.
  for (let offset = 0; offset < keys.length; offset += 8) {
    const buckets = await Promise.all(keys.slice(offset, offset + 8).map(async slot => {
      const value = await storage.get(metadata.blockRefs[slot].key);
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("UNSAFE_STABLE_ORDER_INDEX");
      return value;
    }));
    for (const bucket of buckets) for (const [key, transactionNo] of Object.entries(bucket)) {
      if (!key.startsWith(indexKey + "\0")) continue;
      if (typeof transactionNo !== "string" || !/^\d{7,12}$/.test(transactionNo)
          || key !== indexKey + "\0" + transactionNo) throw new Error("UNSAFE_STABLE_ORDER_INDEX");
      transactions.add(transactionNo);
    }
  }
  return [...transactions];
}
