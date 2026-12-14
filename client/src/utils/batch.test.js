/** @jest-environment node */
import { Blob } from "buffer";
import { createTransferPayload, unpackTransfer, fileProgress, fileKey, BATCH_TYPE } from "./batch";

test("progress crosses files in selection order and excludes manifest bytes", () => {
  const files = [{ size: 100 }, { size: 200 }];
  expect(fileProgress(files, 20, 20)).toEqual([0, 0]);
  expect(fileProgress(files, 70, 20)).toEqual([50, 0]);
  expect(fileProgress(files, 220, 20)).toEqual([100, 50]);
  expect(fileProgress(files, 320, 20)).toEqual([100, 100]);
});
test("zero-byte file is complete on batch confirmation", () => {
  expect(fileProgress([{ size: 0 }], 0, 0, true)).toEqual([100]);
});
test("file identity distinguishes metadata", () => {
  expect(fileKey({name: "a", size: 1})).not.toBe(fileKey({name: "a", size: 2}));
});

test("round trips ordered files, MIME types and an empty file", async () => {
  const original = global.File;
  global.File = class extends Blob {
    constructor(parts, name, options) {
      super(parts, options);
      this.name = name;
    }
  };
  try {
    const first = new File(["hello"], "hello.txt", { type: "text/plain" });
    const empty = new File([], "empty.txt", { type: "text/plain" });
    const last = new File([new Uint8Array([1, 2, 255])], "data.bin", { type: "application/octet-stream" });
    const { payload, headerBytes } = createTransferPayload([first, empty, last]);
    expect(payload.type).toBe(BATCH_TYPE);
    expect(payload.size).toBe(headerBytes + 8);
    const result = await unpackTransfer(payload, { type: payload.type });
    expect(result.map(file => file.name)).toEqual(["hello.txt", "empty.txt", "data.bin"]);
    expect(await result[0].blob.text()).toBe("hello");
    expect(result[1].blob.size).toBe(0);
    expect(result[2].blob.type).toBe("application/octet-stream");
    expect(Array.from(new Uint8Array(await result[2].blob.arrayBuffer()))).toEqual([1, 2, 255]);
    await expect(unpackTransfer(payload.slice(0, -1), { type: BATCH_TYPE })).rejects.toThrow();
    const single = createTransferPayload([first]);
    expect(single.payload.name).toBe("cipherdrop-transfer.cdbatch");
    expect(single.headerBytes).toBeGreaterThan(0);
    expect((await unpackTransfer(single.payload, { type: BATCH_TYPE }))[0].name).toBe("hello.txt");
  } finally {
    global.File = original;
  }
});
