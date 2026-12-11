import { webcrypto } from "crypto";
import { TextEncoder, TextDecoder } from "util";
import {
  generateECDHKeyPair,
  deriveAESKey,
  deriveSafetyCode,
  encryptBinaryChunk,
  decryptBinaryChunk,
  encryptChunk,
  decryptChunk,
} from "./crypto";

beforeAll(() => {
  if (!globalThis.crypto?.subtle) {
    Object.defineProperty(globalThis, "crypto", {
      value: webcrypto,
      configurable: true,
    });
  }
  if (!globalThis.TextEncoder) {
    globalThis.TextEncoder = TextEncoder;
  }
  if (!globalThis.TextDecoder) {
    globalThis.TextDecoder = TextDecoder;
  }
});

describe("crypto utilities", () => {
  test("ECDH key exchange derives matching AES keys and safety codes", async () => {
    const alice = await generateECDHKeyPair();
    const bob = await generateECDHKeyPair();

    const aliceKey = await deriveAESKey(alice.keyPair.privateKey, bob.publicJwk);
    const bobKey = await deriveAESKey(bob.keyPair.privateKey, alice.publicJwk);

    const aliceCode = await deriveSafetyCode(alice.publicJwk, bob.publicJwk);
    const bobCode = await deriveSafetyCode(bob.publicJwk, alice.publicJwk);

    expect(aliceCode).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}$/);
    expect(aliceCode).toBe(bobCode);

    const payload = new Uint8Array([1, 2, 3, 4, 42, 99, 255]);
    const encryptedFrame = await encryptBinaryChunk(aliceKey, payload.buffer);
    const decrypted = await decryptBinaryChunk(bobKey, encryptedFrame);

    expect(Array.from(decrypted)).toEqual(Array.from(payload));
  });

  test("legacy base64 chunk encrypt/decrypt round-trips cleanly", async () => {
    const alice = await generateECDHKeyPair();
    const bob = await generateECDHKeyPair();
    const aliceKey = await deriveAESKey(alice.keyPair.privateKey, bob.publicJwk);
    const bobKey = await deriveAESKey(bob.keyPair.privateKey, alice.publicJwk);

    const original = new TextEncoder().encode("CipherDrop P2P test payload");
    const chunks = await encryptChunk(aliceKey, original.buffer);
    expect(chunks).toHaveLength(1);

    const decrypted = await decryptChunk(bobKey, chunks[0].iv, chunks[0].cipher);
    expect(new TextDecoder().decode(decrypted)).toBe("CipherDrop P2P test payload");
  });
});
