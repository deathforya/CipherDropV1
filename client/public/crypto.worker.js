/* eslint-disable no-restricted-globals */
const IV_BYTES = 12;
let aesKey = null;

self.onmessage = async (event) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === "init") {
    try {
      if (!self.crypto?.subtle) {
        self.postMessage({
          type: "initError",
          error: "Web Crypto API unavailable (HTTPS required)",
        });
        return;
      }
      aesKey = msg.aesKey || null;
      if (!aesKey) {
        self.postMessage({ type: "initError", error: "Missing AES key" });
        return;
      }
      self.postMessage({ type: "ready" });
    } catch (err) {
      self.postMessage({ type: "initError", error: err.message });
    }
    return;
  }

  const { id, type, buffer } = msg;
  if (!aesKey) {
    self.postMessage({ id, ok: false, error: "Worker AES key not initialized" });
    return;
  }

  try {
    if (type === "encrypt") {
      const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
      const encrypted = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv },
        aesKey,
        buffer
      );
      const cipherBytes = new Uint8Array(encrypted);
      const frame = new Uint8Array(IV_BYTES + cipherBytes.byteLength);
      frame.set(iv, 0);
      frame.set(cipherBytes, IV_BYTES);

      self.postMessage({ id, ok: true, buffer: frame.buffer }, [frame.buffer]);
      return;
    }

    if (type === "decrypt") {
      const frame = new Uint8Array(buffer);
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

      self.postMessage({ id, ok: true, buffer: plain }, [plain]);
      return;
    }

    self.postMessage({ id, ok: false, error: `Unknown worker op: ${type}` });
  } catch (err) {
    self.postMessage({
      id,
      ok: false,
      error: err?.message || "Worker crypto operation failed",
    });
  }
};
