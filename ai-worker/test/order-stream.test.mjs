import assert from "node:assert/strict";
import test from "node:test";
import { readOrderSnapshot, OrderStreamError } from "../src/order-stream.js";
const encoder=new TextEncoder();
function request(chunks){return new Request("https://local/sync",{method:"POST",duplex:"half",body:new ReadableStream({start(controller){for(const chunk of chunks)controller.enqueue(typeof chunk==="string"?encoder.encode(chunk):chunk);controller.close();}})});}
test("streaming retains UTF-8 values across every byte boundary, metadata after orders, and numeric order keys",async()=>{
 const raw=encoder.encode(JSON.stringify({orders:[{transactionNo:"10760001",name:"娃娃🦒",items:[{name:"規格\"",quantity:3,price:12.5}]}],updatedAt:"2026-10-17T15:00:00Z",retentionDays:90}));
 const orders=[];const meta=await readOrderSnapshot(request(Array.from(raw,byte=>new Uint8Array([byte]))),(value,index)=>orders.push([index,value]));
 assert.equal(meta.orderCount,1);assert.equal(meta.retentionDays,90);assert.equal(meta.receivedBytes,raw.length);
 assert.deepEqual(orders,[[0,{transactionNo:"10760001",name:"娃娃🦒",items:[{name:'規格"',quantity:3,price:12.5}]}]]);
});
for(const body of ['{}','{"orders":{}}','[]','{"orders":[],"orders":[]}','{"orders":[{}]','{"orders":[]} garbage'])test("invalid stream preserves rejection: "+body,async()=>{
 await assert.rejects(readOrderSnapshot(request([body]),()=>{}),OrderStreamError);
});
test("input byte bound fails closed without silently accepting a prefix",async()=>{
 let seen=0;await assert.rejects(readOrderSnapshot(request(['{"orders":[{}',',{}]}']),()=>seen++,15),error=>error.data.error==="ORDER_PAYLOAD_TOO_LARGE"&&error.status===413);
 assert.equal(seen,1);
});
test("business validation errors survive parser callbacks",async()=>{
 await assert.rejects(readOrderSnapshot(request(['{"orders":[{}]}']),()=>{throw new OrderStreamError("INVALID_ORDER_DATA",400,{index:0});}),error=>error.data.error==="INVALID_ORDER_DATA"&&error.data.index===0);
});

test("malformed bounded uploads drain to EOF rather than resetting the caller connection",async()=>{
 let reads=0,cancelled=false;
 const body=new ReadableStream({pull(controller){reads++;if(reads===1)controller.enqueue(encoder.encode('{"orders":{}}'));else if(reads===2)controller.enqueue(encoder.encode(' '));else controller.close();},cancel(){cancelled=true;}});
 await assert.rejects(readOrderSnapshot(new Request("https://local",{method:"POST",body,duplex:"half"}),()=>{}),error=>error.data.error==="INVALID_ORDER_DATA");
 assert.equal(cancelled,false);assert.equal(reads,3);
});
test("NAS line-framed snapshots preserve escaped values and reject incomplete or ambiguous framing", async () => {
  const rows = [{ transactionNo: "1", name: '引號"、換行\n與🦒' }, { transactionNo: "2" }];
  const head = '{"updatedAt":"2026-12-01T04:00:00Z","retentionDays":90,"orders":[';
  const send = async (body, seen) => {
    const source = request(Array.from(encoder.encode(body), byte => new Uint8Array([byte])));
    source.headers.set("Content-Type", "application/json; profile=erp-order-lines-v1");
    return readOrderSnapshot(source, order => seen.push(order));
  };
  const seen = [];
  const body = [head, JSON.stringify(rows[0]), "," + JSON.stringify(rows[1]), "]}"].join("\n");
  assert.equal((await send(body, seen)).orderCount, 2);
  assert.deepEqual(seen, JSON.parse(body).orders);
  assert.equal((await send(head + "\n]}", [])).orderCount, 0);
  for (const invalid of [body.slice(0, -1), body.replace("\n,", "\n"), body + " extra", head + "\nnull\n]}"]) {
    await assert.rejects(send(invalid, []), OrderStreamError);
  }
});
