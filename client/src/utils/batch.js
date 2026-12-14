// A batch is a small encrypted manifest followed by the original file bytes,
// in selection order. The signaling API still sees a single bounded payload.
export const BATCH_TYPE = "application/x-cipherdrop-batch";
export const MAX_BATCH_FILES = 100;
export const MAX_MANIFEST_BYTES = 256 * 1024;
export const MAX_TRANSFER_BYTES = 1024 * 1024 * 1024;

export function fileKey(file) {
  return JSON.stringify([file.name, file.size, file.lastModified, file.type]);
}

export function createTransferPayload(files) {
  if (!files.length || files.length > MAX_BATCH_FILES) {
    throw new Error("Select between 1 and 100 files.");
  }
  if (files.length === 1 && files[0].type !== BATCH_TYPE) {
    if (files[0].size > MAX_TRANSFER_BYTES) throw new Error("Transfer exceeds the 1 GB limit.");
    return { payload: files[0], headerBytes: 0 };
  }
  const manifest = new TextEncoder().encode(JSON.stringify(files.map(file => ({
    name: file.name, size: file.size, type: file.type,
  }))));
  if (manifest.length > MAX_MANIFEST_BYTES) throw new Error("File metadata is too large.");
  const prefix = new Uint8Array(4);
  new DataView(prefix.buffer).setUint32(0, manifest.length);
  const headerBytes = prefix.length + manifest.length;
  const payload = new File([prefix, manifest, ...files], "cipherdrop-" + files.length + "-files.cdbatch", { type: BATCH_TYPE });
  if (payload.size > MAX_TRANSFER_BYTES) throw new Error("Transfer exceeds the 1 GB limit (including batch metadata).");
  return { payload, headerBytes };
}

export function fileProgress(files, sentBytes, headerBytes, completed = false) {
  let offset = headerBytes;
  return files.map(file => {
    const sent = Math.max(0, Math.min(file.size, sentBytes - offset));
    const reached = sentBytes >= offset;
    const percent = completed ? 100 : file.size ? sent / file.size * 100 : reached && sentBytes > 0 ? 100 : 0;
    offset += file.size;
    return percent;
  });
}

export async function unpackTransfer(blob, meta) {
  if (meta.type !== BATCH_TYPE) return [{ name: meta.fileName || "downloaded-file", blob }];
  if (blob.size < 4) throw new Error("Invalid batch header.");
  const length = new DataView(await blob.slice(0, 4).arrayBuffer()).getUint32(0);
  if (!length || length > MAX_MANIFEST_BYTES || length > blob.size - 4) throw new Error("Invalid batch manifest length.");
  const manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await blob.slice(4, 4 + length).arrayBuffer()));
  if (!Array.isArray(manifest) || !manifest.length || manifest.length > MAX_BATCH_FILES) throw new Error("Invalid file manifest.");
  let offset = 4 + length;
  const files = manifest.map(item => {
    if (!item || typeof item.name !== "string" || !item.name || typeof item.type !== "string" ||
        !Number.isSafeInteger(item.size) || item.size < 0 || item.size > blob.size - offset) {
      throw new Error("Invalid file metadata in batch.");
    }
    const name = Array.from(item.name, char => char.charCodeAt(0) < 32 || char === "/" || char === "\\" ? "_" : char).join("");
    const fileBlob = blob.slice(offset, offset + item.size, item.type);
    offset += item.size;
    return { name, blob: fileBlob };
  });
  if (offset !== blob.size) throw new Error("Batch size does not match its manifest.");
  return files;
}
