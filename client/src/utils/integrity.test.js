/** @jest-environment node */
import { webcrypto } from "crypto";
import { Blob } from "buffer";
import { transferDigest } from "./integrity";
test("digest is deterministic and detects changes across block boundaries", async () => {
  const original = global.crypto;
  Object.defineProperty(global, "crypto", { configurable: true, value: webcrypto });
  try {
    const prefix = new Uint8Array(1024 * 1024);
    const a = await transferDigest(new Blob([prefix, "a"]));
    expect(a).toMatch(/^[a-f0-9]{64}$/);
    expect(await transferDigest(new Blob([prefix, "a"]))).toBe(a);
    expect(await transferDigest(new Blob([prefix, "b"]))).not.toBe(a);
  } finally { Object.defineProperty(global, "crypto", { configurable: true, value: original }); }
});
