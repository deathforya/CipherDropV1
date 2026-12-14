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
  let diskBytes = 0;
  let disposed = false;
  const flush = () => {
    if (!parts.length) return;
    const block = new Blob(parts);
    parts = [];
    pending = 0;
    if (handle) chain = chain.then(async () => { if (disposed) throw new Error("Receive storage disposed."); await writer.write(block); diskBytes += block.size; });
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
    snapshot(start,end,type) {
      if (closed || start<0 || end>bytes || end<start) return Promise.reject(new Error("Invalid receive snapshot."));
      flush();
      if (!handle) return Promise.resolve(new Blob(blocks).slice(start,end,type));
      let result;
      const task=chain.then(async()=>{
        if(disposed)throw new Error("Receive storage disposed.");
        await writer.close(); writer=undefined;
        const file=await handle.getFile();
        // Copy the completed range into an independent Blob before reopening the file.
        const pieces=[];
        for(let p=start;p<end;p+=BLOCK)pieces.push(await file.slice(p,Math.min(p+BLOCK,end)).arrayBuffer());
        result=new Blob(pieces,{type});
        writer=await handle.createWritable({keepExistingData:true}); await writer.seek(diskBytes);
      });
      chain=task;chain.catch(()=>{});return task.then(()=>result);
    },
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
      disposed = true;
      parts = []; blocks = [];
      await chain.catch(() => {});
      if (writer) await writer.abort().catch(() => {});
      if (root && name) await root.removeEntry(name).catch(() => {});
    },
  };
}
