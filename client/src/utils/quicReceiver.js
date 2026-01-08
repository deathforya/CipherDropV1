/* global WebTransport */
import { WorkerPool } from "./workerPool";

export async function startQuicReceive({
  quicUrl,
  sessionCode,
  aesKeyRaw,
  onMeta,
  onChunk,
  onDone,
  onError,
}) {
  let wt = null;
  let decryptPool = null;

  try {
    const baseUrl = quicUrl.endsWith("/") ? quicUrl.slice(0, -1) : quicUrl;
    const url = `${baseUrl}/transport?code=${sessionCode}&role=receiver`;
    console.log("🚀 Connecting to WebTransport:", url);

    wt = new WebTransport(url);

    // Set a timeout for connection
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error("WebTransport connection timeout")), 10000)
    );

    await Promise.race([wt.ready, timeoutPromise]);
    console.log("✅ WebTransport ready");

    const { value: stream } = await wt.incomingBidirectionalStreams.getReader().read();
    const reader = stream.readable.getReader();
    const decoder = new TextDecoder();

    decryptPool = new WorkerPool(
      () => new Worker(new URL("./decryptWorker.js", import.meta.url)),
      Math.min(4, navigator.hardwareConcurrency || 2)
    );

    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        console.log("🏁 WebTransport stream closed by sender");
        break;
      }

      const frame = new Uint8Array(value);
      const type = frame[0];
      const payload = frame.subarray(1);

      if (type === 1) {
        // Control JSON
        try {
          const msg = JSON.parse(decoder.decode(payload));
          if (msg.type === "file-meta") onMeta?.(msg);
          if (msg.type === "all-done") {
            onDone?.();
            break;
          }
        } catch (e) {
          console.error("❌ Failed to parse control message:", e);
        }
      } else if (type === 2) {
        // Encrypted Chunk
        const res = await decryptPool.runJob(
          { type: "decrypt", aesKeyRaw, encryptedChunk: payload.buffer },
          [payload.buffer]
        );

        onChunk?.(new Uint8Array(res.decryptedChunk));
      }
    }

    // Cleanup
    await wt.close();
    decryptPool.terminate();
  } catch (err) {
    console.error("❌ WebTransport Receiver Error:", err);
    if (wt) wt.close().catch(() => { });
    if (decryptPool) decryptPool.terminate();
    onError?.(err);
  }
}
