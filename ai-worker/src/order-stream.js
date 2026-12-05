import { JSONParser, TokenType } from "@streamparser/json";

// Keep only the current raw order. The caller retains normalized business data.
export class OrderStreamError extends Error {
  constructor(error, status = 400, details = {}) {
    super(error); this.status = status; this.data = { ok: false, error, ...details };
  }
}
export const lineOrderContentType = "application/json; profile=erp-order-lines-v1";
export const orderSyncModeHeader = "X-Erp-Order-Sync-Mode";

// The NAS writes valid JSON with one complete order per line. Native JSON.parse
// handles each order independently, including escaped newlines in product names.
function lineOrderParser(onOrder, delta) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let metadata, pending = "", count = 0;
  function line(text) {
    if (!metadata) {
      const header = delta
        ? /^\{"updatedAt":"([^"\\]+)","retentionDays":90,"baseUpdatedAt":"([^"\\]+)","expectedOrderCount":(\d+),"deletedTransactionNos":(\[.*\]),"orders":\[$/
        : /^\{"updatedAt":"([^"\\]+)","retentionDays":90,"orders":\[$/;
      const match = header.exec(text);
      if (!match) throw new OrderStreamError("INVALID_ORDER_DATA");
      metadata = { updatedAt: JSON.parse('"' + match[1] + '"'), retentionDays: 90 };
      if (delta) Object.assign(metadata, {
        baseUpdatedAt: JSON.parse('"' + match[2] + '"'), expectedOrderCount: Number(match[3]),
        deletedTransactionNos: JSON.parse(match[4]),
      });
      return;
    }
    if (count > 0 && !text.startsWith(",")) throw new OrderStreamError("INVALID_JSON");
    const order = JSON.parse(count ? text.slice(1) : text);
    if (!order || typeof order !== "object" || Array.isArray(order)) throw new OrderStreamError("INVALID_ORDER_DATA");
    onOrder(order, count++);
  }
  return {
    write(bytes) {
      const pieces = decoder.decode(bytes, { stream: true }).split("\n");
      pending += pieces[0];
      if (pieces.length === 1) return;
      line(pending);
      for (let i = 1; i < pieces.length - 1; i++) line(pieces[i]);
      pending = pieces.at(-1);
    },
    finish() {
      if (!metadata || pending + decoder.decode() !== "]}") throw new OrderStreamError("INVALID_JSON");
      return { ...metadata, orderCount: count };
    },
  };
}

function genericOrderParser(onOrder) {
  const parser = new JSONParser({ paths: ["$.orders.*", "$.updatedAt", "$.retentionDays"], keepStack: false });
  const metadata = {};
  const topKeys = new Set();
  let depth = 0, previous, key, seenOrders = false, count = 0;
  parser.onToken = ({ token, value }) => {
    if (depth === 0 && previous === undefined && token !== TokenType.LEFT_BRACE) throw new OrderStreamError("INVALID_ORDER_DATA");
    if (depth === 1 && token === TokenType.STRING && (previous === TokenType.LEFT_BRACE || previous === TokenType.COMMA)) {
      key = value;
      if (topKeys.has(key)) throw new OrderStreamError("DUPLICATE_ORDER_FIELD");
      topKeys.add(key);
    }
    if (depth === 1 && previous === TokenType.COLON && key === "orders") {
      if (token !== TokenType.LEFT_BRACKET) throw new OrderStreamError("INVALID_ORDER_DATA");
      seenOrders = true;
    }
    if (token === TokenType.LEFT_BRACE || token === TokenType.LEFT_BRACKET) depth++;
    else if (token === TokenType.RIGHT_BRACE || token === TokenType.RIGHT_BRACKET) depth--;
    previous = token;
  };
  parser.onValue = ({ value, key: valueKey, stack }) => {
    if (stack.length === 2 && stack[1].key === "orders") onOrder(value, count++);
    else if (stack.length === 1) metadata[valueKey] = value;
  };
  return {
    write(bytes) { parser.write(bytes); },
    finish() {
      if (!parser.isEnded) parser.end();
      if (!seenOrders) throw new OrderStreamError("INVALID_ORDER_DATA");
      return { ...metadata, orderCount: count };
    },
  };
}

export async function readOrderSnapshot(request, onOrder, maxBytes = 100 * 1024 * 1024) {
  if (!request.body) throw new OrderStreamError("INVALID_JSON");
  const mode = request.headers.get(orderSyncModeHeader);
  if (mode !== null && mode !== "full" && mode !== "delta") throw new OrderStreamError("INVALID_ORDER_SYNC_MODE");
  const framed = request.headers.get("Content-Type") === lineOrderContentType;
  if (mode === "delta" && !framed) throw new OrderStreamError("INVALID_ORDER_DATA");
  const encoding = (request.headers.get("Content-Encoding") || "identity").toLowerCase();
  if (encoding !== "gzip" && encoding !== "identity") throw new OrderStreamError("UNSUPPORTED_ORDER_ENCODING", 415);
  const parser = framed ? lineOrderParser(onOrder, mode === "delta") : genericOrderParser(onOrder);
  const body = encoding === "gzip" ? request.body.pipeThrough(new DecompressionStream("gzip")) : request.body;
  const reader = body.getReader();
  let bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new OrderStreamError("ORDER_PAYLOAD_TOO_LARGE", 413, { limitBytes: maxBytes, receivedBytes: bytes });
      for (let offset = 0; offset < value.byteLength; offset += 64 * 1024) parser.write(value.subarray(offset, offset + 64 * 1024));
    }
    return { ...parser.finish(), mode, receivedBytes: bytes };
  } catch (error) {
    // Finish bounded, authenticated uploads before responding to validation errors.
    // Cancelling an incomplete HTTP body can reset the caller's connection.
    if (error instanceof OrderStreamError && error.status === 413) await reader.cancel().catch(() => {});
    else {
      try {
        while (true) {
          const remainder = await reader.read();
          if (remainder.done) break;
          bytes += remainder.value.byteLength;
          if (bytes > maxBytes) { await reader.cancel(); break; }
        }
      } catch { /* Preserve the original validation error. */ }
    }
    if (error instanceof OrderStreamError) throw error;
    throw new OrderStreamError("INVALID_JSON");
  } finally { reader.releaseLock(); }
}
