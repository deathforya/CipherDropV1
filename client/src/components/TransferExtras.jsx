import React, { useEffect, useState } from "react";
export function FilePreview({ file }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!/^image\/(png|jpeg|webp|gif|avif)$/.test(file.type) || typeof URL.createObjectURL !== "function") return;
    const next = URL.createObjectURL(file); setUrl(next); return () => URL.revokeObjectURL(next);
  }, [file]);
  return url ? <img className="sender-file-icon file-thumbnail" src={url} alt="" /> : <div className="sender-file-icon" aria-hidden="true">{(file.name.includes(".") ? file.name.split(".").pop() : "FILE").toUpperCase().slice(0,4)}</div>;
}
export function playCompletion() {
  // Optional sound: browsers may block audio without prior user activation.
  try {
    if (localStorage.getItem("cipherdrop-sound") !== "on") return;
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) return;
    const ctx = new Audio(); const osc = ctx.createOscillator(); const gain = ctx.createGain();
    osc.type = "sine"; osc.frequency.setValueAtTime(523,ctx.currentTime); osc.frequency.setValueAtTime(659,ctx.currentTime+.12);
    gain.gain.setValueAtTime(.07,ctx.currentTime); gain.gain.exponentialRampToValueAtTime(.001,ctx.currentTime+.28);
    osc.connect(gain).connect(ctx.destination); osc.start(); osc.stop(ctx.currentTime+.3); osc.onended=()=>ctx.close().catch(()=>{});
  } catch {}
}
// ZIP32 stored entries; CRC32 calculated in bounded slices, without compression.
const table = Uint32Array.from({length:256},(_,n)=>{let c=n;for(let k=0;k<8;k++)c=(c&1)?0xedb88320^(c>>>1):c>>>1;return c>>>0;});
async function crc32(blob) { let crc=0xffffffff; for(let p=0;p<blob.size;p+=1024*1024){const bytes=new Uint8Array(await blob.slice(p,p+1024*1024).arrayBuffer());for(const b of bytes)crc=table[(crc^b)&255]^(crc>>>8);}return (crc^0xffffffff)>>>0; }
function header(length, signature){const bytes=new Uint8Array(length);const view=new DataView(bytes.buffer);view.setUint32(0,signature,true);return {bytes,view};}
export async function downloadZip(downloads) {
  const parts=[], central=[];let offset=0,centralSize=0;const names=new Set();
  for(const item of downloads){
    const blob=await (await fetch(item.url)).blob();let name=item.name.replace(/[\\/]/g,"_")||"file";let candidate=name,n=2;while(names.has(candidate))candidate=n+++"-"+name;names.add(candidate);
    const bytes=new TextEncoder().encode(candidate);const crc=await crc32(blob);
    const local=header(30,0x04034b50);local.view.setUint16(4,20,true);local.view.setUint16(6,0x800,true);local.view.setUint32(14,crc,true);local.view.setUint32(18,blob.size,true);local.view.setUint32(22,blob.size,true);local.view.setUint16(26,bytes.length,true);
    const dir=header(46,0x02014b50);dir.view.setUint16(4,20,true);dir.view.setUint16(6,20,true);dir.view.setUint16(8,0x800,true);dir.view.setUint32(16,crc,true);dir.view.setUint32(20,blob.size,true);dir.view.setUint32(24,blob.size,true);dir.view.setUint16(28,bytes.length,true);dir.view.setUint32(42,offset,true);
    parts.push(local.bytes,bytes,blob);central.push(dir.bytes,bytes);offset+=30+bytes.length+blob.size;centralSize+=46+bytes.length;
  }
  const end=header(22,0x06054b50);end.view.setUint16(8,downloads.length,true);end.view.setUint16(10,downloads.length,true);end.view.setUint32(12,centralSize,true);end.view.setUint32(16,offset,true);
  const url=URL.createObjectURL(new Blob([...parts,...central,end.bytes],{type:"application/zip"}));const link=document.createElement("a");link.href=url;link.download="CipherDrop-files.zip";document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
}
