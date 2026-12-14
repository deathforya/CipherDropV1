import { encryptChunk, decryptChunk } from "./crypto";
export async function sealControl(key, value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  if (bytes.length > 256 * 1024) throw new Error("Offer too large.");
  return encryptChunk(key, bytes.buffer);
}
export async function openControl(key, frames) {
  if (!Array.isArray(frames) || !frames.length || frames.length > 4) throw new Error("Invalid encrypted offer.");
  const parts = await Promise.all(frames.map(f => {
    if (typeof f?.iv !== "string" || typeof f?.cipher !== "string" || f.cipher.length > 90000) throw new Error("Invalid encrypted offer.");
    return decryptChunk(key, f.iv, f.cipher);
  }));
  return JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(await new Blob(parts).arrayBuffer()));
}
export async function passwordProof(password, salt) {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({name:"PBKDF2",salt:new TextEncoder().encode(salt),iterations:600000,hash:"SHA-256"},material,256);
  return Array.from(new Uint8Array(bits), b=>b.toString(16).padStart(2,"0")).join("");
}
