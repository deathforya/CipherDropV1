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
