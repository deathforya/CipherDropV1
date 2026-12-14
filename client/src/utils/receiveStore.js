// Disk-backed temporary receive storage when available; never upload file bytes.
const BLOCK = 1024 * 1024;
export async function createReceiveStore(expectedSize) {
  let root, handle, writer, name;
  if (expectedSize >= 16 * BLOCK && typeof navigator !== "undefined" && navigator.storage?.getDirectory) {
    try {
      root = await navigator.storage.getDirectory();
      name = "cipherdrop-" + crypto.randomUUID() + ".tmp";
      handle = await root.getFileHandle(name, { create: true });
      writer = await handle.createWritable();
    } catch {
      if (root && name) await root.removeEntry(name).catch(() => {});
      root = handle = writer = name = undefined;
    }
  }
  let parts = [], blocks = [], bytes = 0, pending = 0, closed = false;
  let chain = Promise.resolve();
  const flush = () => {
    if (!parts.length) return;
    const block = new Blob(parts);
    parts = [];
    pending = 0;
    if (writer) chain = chain.then(() => writer.write(block));
    else blocks.push(block);
    chain.catch(() => {});
  };
  return {
    append(buffer) {
      if (closed || bytes + buffer.byteLength > expectedSize) throw new Error("Received more bytes than declared.");
      bytes += buffer.byteLength;
      pending += buffer.byteLength;
      parts.push(buffer);
      if (pending >= BLOCK) flush();
    },
    async drain() { await chain; },
    async finish(type) {
      if (closed || bytes !== expectedSize) throw new Error("Incomplete transfer.");
      flush();
      await chain;
      if (writer) {
        await writer.close();
        writer = undefined;
        const file = await handle.getFile();
        closed = true;
        return file.slice(0, file.size, type);
      }
      closed = true;
      const blob = new Blob(blocks, { type });
      blocks = [];
      return blob;
    },
    async dispose() {
      closed = true;
      parts = []; blocks = [];
      await chain.catch(() => {});
      if (writer) await writer.abort().catch(() => {});
      if (root && name) await root.removeEntry(name).catch(() => {});
    },
  };
}
