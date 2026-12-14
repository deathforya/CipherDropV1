/** @jest-environment node */
import { createReceiveStore } from "./receiveStore";
import { Blob } from "buffer";
test("groups received chunks and validates declared length", async () => {
  const original = global.Blob;
  global.Blob = Blob;
  try {
    const store = await createReceiveStore(3);
    store.append(new Uint8Array([1, 2]).buffer);
    store.append(new Uint8Array([3]).buffer);
    expect(() => store.append(new Uint8Array([4]).buffer)).toThrow();
    const blob = await store.finish("application/octet-stream");
    expect(Array.from(new Uint8Array(await blob.arrayBuffer()))).toEqual([1, 2, 3]);
    await store.dispose();
    const incomplete = await createReceiveStore(3);
    await expect(incomplete.finish("text/plain")).rejects.toThrow();
    await incomplete.dispose();
  } finally { global.Blob = original; }
});

test("completed ranges can be read while later bytes are still arriving", async()=>{const original=global.Blob;global.Blob=Blob;try{const store=await createReceiveStore(4);store.append(new Uint8Array([1,2]));const first=await store.snapshot(0,2,"application/octet-stream");store.append(new Uint8Array([3,4]));expect(Array.from(new Uint8Array(await first.arrayBuffer()))).toEqual([1,2]);expect((await store.finish("")).size).toBe(4);await store.dispose();}finally{global.Blob=original;}});
