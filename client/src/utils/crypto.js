function assertWebCryptoAvailable() {
  if (typeof crypto === "undefined" || !crypto?.subtle) {
    throw new Error(
      "Web Crypto API requires HTTPS or localhost. Please open CipherDrop over HTTPS."
    );
  }
}

export async function generateECDHKeyPair() {
  assertWebCryptoAvailable();
  const keyPair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveKey", "deriveBits"]
  );

  const publicJwk = await crypto.subtle.exportKey("jwk", keyPair.publicKey);
  return { keyPair, publicJwk };
}

export async function importPublicKey(jwk) {
  return crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "ECDH", namedCurve: "P-256" },
    true,
    []
  );
}

export async function deriveAESKey(privateKey, remotePubKeyJwk) {
  const remoteKey = await importPublicKey(remotePubKeyJwk);

  return crypto.subtle.deriveKey(
    { name: "ECDH", public: remoteKey },
    privateKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

/**
 * Derive a deterministic 8-char safety verification code from both ECDH public keys.
 * Both sender and receiver see the exact same code if there is no MITM.
 */
export async function deriveSafetyCode(localPubJwk, remotePubJwk) {
  if (!localPubJwk?.x || !localPubJwk?.y || !remotePubJwk?.x || !remotePubJwk?.y) {
    return "";
  }
  const pair = [
    `${localPubJwk.x}.${localPubJwk.y}`,
    `${remotePubJwk.x}.${remotePubJwk.y}`,
  ].sort();
  const encoded = new TextEncoder().encode(pair.join("|"));
  const hash = await crypto.subtle.digest("SHA-256", encoded);
  const bytes = new Uint8Array(hash);
  const hex = Array.from(bytes.slice(0, 4))
    .map((b) => b.toString(16).padStart(2, "0").toUpperCase())
    .join("");
  return `${hex.slice(0, 4)}-${hex.slice(4, 8)}`;
}

export const CHUNK_SIZE = 64 * 1024; // Legacy JSON chunks
const IV_BYTES = 12;
const GCM_TAG_BYTES = 16;
export const ENCRYPTED_FRAME_OVERHEAD = IV_BYTES + GCM_TAG_BYTES;

/**
 * Encrypts a single Uint8Array/ArrayBuffer chunk into a compact binary frame:
 * [12-byte IV][AES-GCM ciphertext + 16-byte auth tag]
 */
export async function encryptBinaryChunk(aesKey, data) {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    aesKey,
    data
  );

  const cipherBytes = new Uint8Array(encrypted);
  const frame = new Uint8Array(IV_BYTES + cipherBytes.byteLength);
  frame.set(iv, 0);
  frame.set(cipherBytes, IV_BYTES);
  return frame.buffer;
}

/**
 * Decrypts a binary frame produced by encryptBinaryChunk back into a Uint8Array.
 */
export async function decryptBinaryChunk(aesKey, arrayBuffer) {
  const frame = new Uint8Array(arrayBuffer);
  if (frame.byteLength <= IV_BYTES) {
    throw new Error("Corrupted encrypted frame");
  }
  const iv = frame.subarray(0, IV_BYTES);
  const cipherBytes = frame.subarray(IV_BYTES);

  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv },
    aesKey,
    cipherBytes
  );

  return new Uint8Array(plain);
}

function uint8ArrayToBase64(arr) {
  const CHUNK = 0x8000;
  const parts = [];
  for (let i = 0; i < arr.length; i += CHUNK) {
    parts.push(String.fromCharCode.apply(null, arr.subarray(i, i + CHUNK)));
  }
  return btoa(parts.join(""));
}

function base64ToUint8Array(str) {
  const binary = atob(str);
  const arr = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    arr[i] = binary.charCodeAt(i);
  }
  return arr;
}

export async function encryptChunk(aesKey, fileBuffer) {
  const chunks = [];

  for (let i = 0; i < fileBuffer.byteLength; i += CHUNK_SIZE) {
    const end = Math.min(i + CHUNK_SIZE, fileBuffer.byteLength);
    const chunk = fileBuffer.slice(i, end);

    const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));

    const encrypted = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      aesKey,
      chunk
    );

    chunks.push({
      iv: uint8ArrayToBase64(iv),
      cipher: uint8ArrayToBase64(new Uint8Array(encrypted)),
    });
  }

  return chunks;
}

export async function decryptChunk(aesKey, ivBase64, cipherBase64) {
  const iv = base64ToUint8Array(ivBase64);
  const cipherArray = base64ToUint8Array(cipherBase64);

  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv },
    aesKey,
    cipherArray
  );

  return new Uint8Array(plain);
}
