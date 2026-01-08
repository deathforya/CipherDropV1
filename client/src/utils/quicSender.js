/* global WebTransport */
import { WorkerPool } from "./workerPool";

export async function startQuicSend({
  quicUrl,
  sessionCode,
  files,
  aesKeyRaw,
  onProgress,
  onDone,
  onError,
}) {
  let wt = null;
  let writer = null;
  let encryptPool = null;

  try {
    const baseUrl = quicUrl.endsWith("/") ? quicUrl.slice(0, -1) : quicUrl;
    const url = `${baseUrl}/transport?code=${sessionCode}&role=sender`;
    console.log("🚀 Connecting to WebTransport:", url);

    wt = new WebTransport(url);

    // Set a timeout for connection
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error("WebTransport connection timeout")), 10000)
    );

    await Promise.race([wt.ready, timeoutPromise]);
    console.log("✅ WebTransport ready");

    const bidi = await wt.createBidirectionalStream();
    writer = bidi.writable.getWriter();
    const encoder = new TextEncoder();

    encryptPool = new WorkerPool(
      () => new Worker(new URL("./encryptWorker.js", import.meta.url)),
      Math.min(4, navigator.hardwareConcurrency || 2)
    );

    const sendJSON = async (obj) => {
      const js = encoder.encode(JSON.stringify(obj));
      const frame = new Uint8Array(1 + js.length);
      frame[0] = 1; // Type 1: JSON Control
      frame.set(js, 1);
      await writer.write(frame);
    };

    let totalSize = files.reduce((a, f) => a + f.size, 0);
    let sentSoFar = 0;

    // Send meta for all files first
    for (const f of files) {
      await sendJSON({
        type: "file-meta",
        name: f.name,
        size: f.size,
        mime: f.type || "application/octet-stream",
      });
    }

    // Send file contents
    for (const f of files) {
      let offset = 0;
      const chunkSize = 128 * 1024; // 128KB chunks for WebTransport

      while (offset < f.size) {
        const end = Math.min(offset + chunkSize, f.size);
        const buf = await f.slice(offset, end).arrayBuffer();

        const res = await encryptPool.runJob(
          { type: "encrypt", aesKeyRaw, plainChunk: buf },
          [buf]
        );

        let encrypted = res.encryptedChunk;
        if (encrypted instanceof Blob)
          encrypted = await encrypted.arrayBuffer();

        const chunk = new Uint8Array(encrypted);
        const frame = new Uint8Array(1 + chunk.length);
        frame[0] = 2; // Type 2: Encrypted Data
        frame.set(chunk, 1);

        await writer.write(frame);

        sentSoFar += (end - offset);
        onProgress?.(sentSoFar, totalSize);

        offset = end;
      }
    }

    await sendJSON({ type: "all-done" });
    console.log("🏁 WebTransport transfer completed");

    // Proper cleanup
    await writer.close();
    await wt.close();
    encryptPool.terminate();

    onDone?.();
  } catch (err) {
    console.error("❌ WebTransport Sender Error:", err);
    if (wt) wt.close().catch(() => { });
    if (encryptPool) encryptPool.terminate();
    onError?.(err);
  }
}
