// client/src/utils/decryptWorker.js
/* eslint-disable no-restricted-globals */

const { subtle } = self.crypto;
const IV_LENGTH = 12;

let cachedKey = null;
let cachedKeyBytes = null;

async function getAesKey(aesKeyRaw) {
  if (cachedKey && cachedKeyBytes === aesKeyRaw) {
    return cachedKey;
  }

  const key = await subtle.importKey(
    "raw",
    aesKeyRaw,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"]
  );

  cachedKey = key;
  cachedKeyBytes = aesKeyRaw;
  return key;
}

async function decryptBlock(aesKey, encryptedChunk) {
  const data = new Uint8Array(encryptedChunk);
  if (data.byteLength <= IV_LENGTH) {
    throw new Error("Encrypted block too small");
  }

  const iv = data.slice(0, IV_LENGTH);
  const cipher = data.slice(IV_LENGTH);

  const plain = await subtle.decrypt(
    { name: "AES-GCM", iv },
    aesKey,
    cipher
  );

  return plain;
}

self.onmessage = async (e) => {
  const { type, aesKeyRaw, encryptedChunk } = e.data || {};

  if (type !== "decrypt") {
    self.postMessage({
      type: "error",
      message: "Unsupported message type in decryptWorker",
    });
    return;
  }

  try {
    if (!aesKeyRaw || !encryptedChunk) {
      throw new Error("Missing aesKeyRaw or encryptedChunk");
    }

    const aesKey = await getAesKey(aesKeyRaw);
    const decryptedBuffer = await decryptBlock(aesKey, encryptedChunk);

    self.postMessage(
      {
        type: "decrypted",
        decryptedChunk: decryptedBuffer,
      },
      [decryptedBuffer]
    );
  } catch (err) {
    console.error("decryptWorker error:", err);
    self.postMessage({
      type: "error",
      message: err.message || "decryptWorker failed",
    });
  }
};
