// Bounded-memory SHA-256 hash chain over fixed 1 MiB blocks, domain-separated.
// This is a versioned transcript digest, not the conventional SHA-256 file hash.
export async function transferDigest(blob) {
  const block = 1024 * 1024;
  let state = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("CipherDrop payload digest v1")));
  for (let offset = 0; offset < blob.size; offset += block) {
    const data = new Uint8Array(await blob.slice(offset, offset + block).arrayBuffer());
    const input = new Uint8Array(state.length + data.length);
    input.set(state); input.set(data, state.length);
    state = new Uint8Array(await crypto.subtle.digest("SHA-256", input));
  }
  return Array.from(state, byte => byte.toString(16).padStart(2, "0")).join("");
}
