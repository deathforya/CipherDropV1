// client/src/utils/encryptWorker.js
/* eslint-disable no-restricted-globals */

const { subtle } = self.crypto;
const IV_LENGTH = 12;

// Cache the key inside the worker for reuse
let cachedKey = null;
let cachedKeyBytes = null;

/**
 * Import AES-GCM key from raw bytes.
 * We cache by reference equality of the ArrayBuffer to avoid re-importing
 * for every single chunk when possible.
 */
async function getAesKey(aesKeyRaw) {
  if (cachedKey && cachedKeyBytes === aesKeyRaw) {
    return cachedKey;
  }

  const key = await subtle.importKey(
    "raw",
    aesKeyRaw,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"]
  );

  cachedKey = key;
  cachedKeyBytes = aesKeyRaw;
  return key;
}

async function encryptChunk(aesKey, plainBuffer) {
  const iv = new Uint8Array(IV_LENGTH);
  self.crypto.getRandomValues(iv);

  const cipher = await subtle.encrypt(
    { name: "AES-GCM", iv },
    aesKey,
    plainBuffer
  );

  const cipherBytes = new Uint8Array(cipher);
  const out = new Uint8Array(IV_LENGTH + cipherBytes.byteLength);
  out.set(iv, 0);
  out.set(cipherBytes, IV_LENGTH);

  return out.buffer;
}

self.onmessage = async (e) => {
  const { type, aesKeyRaw, plainChunk } = e.data || {};

  if (type !== "encrypt") {
    self.postMessage({
      type: "error",
      message: "Unsupported message type in encryptWorker",
    });
    return;
  }

  try {
    if (!aesKeyRaw || !plainChunk) {
      throw new Error("Missing aesKeyRaw or plainChunk");
    }

    const aesKey = await getAesKey(aesKeyRaw);
    const encryptedBuffer = await encryptChunk(aesKey, plainChunk);

    self.postMessage(
      {
        type: "encrypted",
        encryptedChunk: encryptedBuffer,
      },
      [encryptedBuffer]
    );
  } catch (err) {
    console.error("encryptWorker error:", err);
    self.postMessage({
      type: "error",
      message: err.message || "encryptWorker failed",
    });
  }
};
