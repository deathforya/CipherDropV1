import React from "react";

// Decorative only: transfer progress and completion remain controlled by Sender.
export default function TransferMotion({ mode, files = [], activeIndex = -1, progress = 0 }) {
  const tokens = mode === "sending" ? files.slice(Math.max(0, activeIndex), Math.max(0, activeIndex) + 3) : files.slice(-3);
  return (
    <div className={"transfer-motion transfer-motion-" + mode} aria-hidden="true">
      <span className="transfer-motion-halo" />
      <span className="transfer-motion-cloud">
        <svg viewBox="0 0 100 64" className="transfer-cloud-svg">
          <defs>
            <linearGradient id={"cloud-" + mode} x1="0" y1="0" x2=".35" y2="1">
              <stop offset="0" stopColor={mode === "select" ? "#eef7ef" : "#9dd6b0"} />
              <stop offset=".52" stopColor={mode === "select" ? "#bedac5" : "#4e9d75"} />
              <stop offset="1" stopColor={mode === "select" ? "#8db39c" : "#164d3c"} />
            </linearGradient>
          </defs>
          <path d="M23 56C9 56 4 47 6 36C8 26 17 20 28 21C31 9 42 4 54 6C67 7 76 16 78 27C89 26 96 33 96 42C96 51 89 56 78 56Z" fill={"url(#cloud-" + mode + ")"} stroke="#67967b" strokeOpacity=".32" />
          <path d="M13 34C16 26 24 24 31 25C36 12 49 9 60 13" fill="none" stroke="#fff" strokeOpacity=".7" strokeWidth="2" strokeLinecap="round" />
          {mode === "success" ? <path d="m38 34 9 9 17-19" fill="none" stroke="white" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" /> : <path d="M50 46V24M41 33l9-9 9 9" fill="none" stroke={mode === "select" ? "#164d3c" : "#fff"} strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />}
        </svg>
      </span>
      {mode !== "success" && tokens.map((file, index) => (
        <span className="transfer-motion-token" key={file.name + "-" + file.lastModified + "-" + index} style={{ "--token-index": index }}>
          <i />{(file.name.includes(".") ? file.name.split(".").pop() : "FILE").slice(0, 4).toUpperCase()}
        </span>
      ))}
      {mode === "sending" && <span className="transfer-motion-meter"><i style={{ width: progress + "%" }} /></span>}
    </div>
  );
}
