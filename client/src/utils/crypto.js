// client/src/utils/crypto.js

// ===== ECDH KEYPAIR / DERIVATION =====

/**
 * Generates an ECDH P-256 key pair.
 */
export async function generateECDHKeyPair() {
  const keyPair = await window.crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true, // extractable so we can derive+export AES key
    ["deriveKey", "deriveBits"]
  );

  const publicJwk = await window.crypto.subtle.exportKey(
    "jwk",
    keyPair.publicKey
  );

  return { keyPair, publicJwk };
}

/**
 * Imports an ECDH public key from JWK format.
 */
export async function importPublicKey(jwk) {
  return window.crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );
}

/**
 * Derives the shared AES-GCM key using ECDH and returns both:
 *  - aesKey: CryptoKey for main thread
 *  - aesKeyRaw: ArrayBuffer for Web Workers
 */
export async function deriveAESKey(privateKey, remotePubKeyJwk) {
  const remoteKey = await importPublicKey(remotePubKeyJwk);

  const aesKey = await window.crypto.subtle.deriveKey(
    { name: "ECDH", public: remoteKey },
    privateKey,
    { name: "AES-GCM", length: 256 },
    true, // extractable so we can export raw bytes for workers
    ["encrypt", "decrypt"]
  );

  const aesKeyRaw = await window.crypto.subtle.exportKey("raw", aesKey);

  return { aesKey, aesKeyRaw };
}

// ===== OPTIONAL CHUNK HELPERS (fallback / reuse) =====
//
// ONE encrypted packet = [12-byte IV | ciphertext+tag]

const PLAIN_CHUNK_SIZE = 128 * 1024; // 128 KB per encryption
const IV_LENGTH = 12;

/**
 * Encrypts a buffer into one or more AES-GCM packets.
 * (Kept for fallback/debug – V3 uses encryptWorker instead.)
 */
export async function encryptChunk(aesKey, fileBuffer) {
  const packets = [];
  const total = fileBuffer.byteLength;

  for (let offset = 0; offset < total; offset += PLAIN_CHUNK_SIZE) {
    const end = Math.min(offset + PLAIN_CHUNK_SIZE, total);
    const slice = fileBuffer.slice(offset, end);

    const iv = window.crypto.getRandomValues(new Uint8Array(IV_LENGTH));

    const encrypted = await window.crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      aesKey,
      slice
    );

    const cipherBytes = new Uint8Array(encrypted);
    const packet = new Uint8Array(IV_LENGTH + cipherBytes.byteLength);
    packet.set(iv, 0);
    packet.set(cipherBytes, IV_LENGTH);

    packets.push(packet.buffer);
  }

  return packets;
}

/**
 * Decrypts ONE AES-GCM packet of format [IV | ciphertext+tag].
 * (Kept for fallback/debug – V3 uses decryptWorker instead.)
 */
export async function decryptPacket(aesKey, packetBuffer) {
  const bytes = new Uint8Array(packetBuffer);
  if (bytes.byteLength <= IV_LENGTH) {
    throw new Error("Packet too small to contain IV + ciphertext");
  }

  const iv = bytes.slice(0, IV_LENGTH);
  const cipher = bytes.slice(IV_LENGTH);

  const plain = await window.crypto.subtle.decrypt(
    { name: "AES-GCM", iv },
    aesKey,
    cipher
  );

  return plain;
}
