import { webcrypto } from "crypto";
import { generateECDHKeyPair, deriveAESKey } from "./crypto";
import {
  createCryptoWorkerPool,
  getOptimalWorkerCount,
} from "./cryptoWorkerPool";

beforeAll(() => {
  if (!globalThis.crypto?.subtle) {
    Object.defineProperty(globalThis, "crypto", {
      value: webcrypto,
      configurable: true,
    });
  }
});

describe("cryptoWorkerPool", () => {
  test("getOptimalWorkerCount scales dynamically to device CPU, RAM, and Save-Data", () => {
    // Low-end / Data-saver device reduces to 1
    expect(getOptimalWorkerCount({ hardwareConcurrency: 8, deviceMemory: 1 })).toBe(1);
    expect(getOptimalWorkerCount({ hardwareConcurrency: 8, connection: { saveData: true } })).toBe(1);

    // Mid-range 4-core / 4GB device
    expect(getOptimalWorkerCount({ hardwareConcurrency: 4, deviceMemory: 4 })).toBe(3);

    // High-spec 12-core / 16GB device scales up automatically
    expect(getOptimalWorkerCount({ hardwareConcurrency: 12, deviceMemory: 16 })).toBe(9);
  });

  test("falls back cleanly and encrypts/decrypts in parallel when Worker is unavailable", async () => {
    const alice = await generateECDHKeyPair();
    const bob = await generateECDHKeyPair();
    const aliceKey = await deriveAESKey(alice.keyPair.privateKey, bob.publicJwk);
    const bobKey = await deriveAESKey(bob.keyPair.privateKey, alice.publicJwk);

    const encPool = await createCryptoWorkerPool(aliceKey, 2);
    const decPool = await createCryptoWorkerPool(bobKey, 2);

    const inputs = [
      new Uint8Array([10, 20, 30]),
      new Uint8Array([40, 50, 60, 70]),
      new Uint8Array([80, 90]),
    ];

    const encrypted = await Promise.all(
      inputs.map((arr) => encPool.encrypt(arr.buffer.slice(0)))
    );
    const decrypted = await Promise.all(
      encrypted.map((buf) => decPool.decrypt(buf))
    );

    expect(decrypted.map((d) => Array.from(d))).toEqual(
      inputs.map((i) => Array.from(i))
    );

    encPool.terminate();
    decPool.terminate();
  });
});
