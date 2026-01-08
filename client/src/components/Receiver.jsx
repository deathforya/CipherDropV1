// client/src/components/Receiver.jsx

import React, { useState, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { getSessionDetails } from "../api/api";
import { generateECDHKeyPair, deriveAESKey } from "../utils/crypto";
import { createSignalingSocket } from "../utils/signal";
import { setupReceiverPeerConnection } from "../utils/receiverConnection";
import { startQuicReceive } from "../utils/quicReceiver";
import { getConfig } from "../api/api";
import { WorkerPool } from "../utils/workerPool";

const formatBytes = (bytes, decimals = 2) => {
  if (bytes === 0) return "0 Bytes";
  const k = 1024;
  const sizes = ["Bytes", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(decimals)) + " " + sizes[i];
};

// -------------------------
// CONNECTION LABEL MAPPER
// -------------------------
const connectionPathLabel = (path) => {
  if (path === "local") return "Direct (Local/LAN)";
  if (path === "stun") return "Direct (STUN P2P)";
  if (path === "turn") return "Relay (TURN)";
  if (path === "webtransport") return "High-Speed (WebTransport)";
  return "Detecting…";
};

export default function Receiver() {
  const navigate = useNavigate();

  const [code, setCode] = useState("");
  const [status, setStatus] = useState("idle");
  const [error, setError] = useState("");

  const [summaryName, setSummaryName] = useState("");
  const [summarySize, setSummarySize] = useState(0);

  const [progress, setProgress] = useState(0);
  const [speedText, setSpeedText] = useState("");
  const [etaText, setEtaText] = useState("");

  const [connectionPath, setConnectionPath] = useState("detecting");

  const socketRef = useRef(null);
  const pcRef = useRef(null);

  const keyPairRef = useRef(null);
  const aesKeyRef = useRef(null);
  const aesKeyRawRef = useRef(null);

  const fileMetaRef = useRef(null);
  const filesMetaRef = useRef([]);
  const receivedChunksRef = useRef([]);

  const receivedBytesRef = useRef(0);
  const lastBytesRef = useRef(0);
  const lastTimestampRef = useRef(Date.now());
  const smoothSpeedRef = useRef(0);

  const iceQueueRef = useRef([]);
  const transferDoneRef = useRef(false);
  const decryptPoolRef = useRef(null);

  const goBackHome = () => navigate("/");

  const handleCodeChange = (e) => {
    setCode(e.target.value.toUpperCase());
    setError("");
  };

  // ---------------------------
  // JOIN SESSION
  // ---------------------------
  async function join() {
    if (!code.trim()) {
      setError("Enter a valid code");
      return;
    }

    // Clean previous
    if (pcRef.current) pcRef.current.close();
    if (socketRef.current) socketRef.current.disconnect();
    if (decryptPoolRef.current) {
      decryptPoolRef.current.terminate();
      decryptPoolRef.current = null;
    }

    // Reset all refs
    fileMetaRef.current = null;
    filesMetaRef.current = [];
    receivedChunksRef.current = [];
    receivedBytesRef.current = 0;

    smoothSpeedRef.current = 0;
    lastBytesRef.current = 0;
    lastTimestampRef.current = Date.now();

    iceQueueRef.current = [];
    transferDoneRef.current = false;

    setStatus("waiting");
    setProgress(0);
    setConnectionPath("detecting");
    setError("");

    try {
      // Validate session
      const response = await getSessionDetails(code);
      if (!response.data.ok) {
        setError("Invalid or expired code");
        setStatus("error");
        return;
      }

      // Connect socket.io
      const BACKEND =
        process.env.REACT_APP_BACKEND_URL || "http://localhost:5000";

      const socket = createSignalingSocket(BACKEND);
      socketRef.current = socket;

      socket.on("session-ready", (fileMeta) => {
        if (!fileMeta) return;
        fileMetaRef.current = fileMeta;
        setSummaryName(fileMeta.fileName);
        setSummarySize(fileMeta.size);
        setStatus("connected");
      });

      socket.on("transfer-cancel-sender", () => {
        setError("Sender cancelled the transfer.");
        setStatus("error");
        if (pcRef.current) pcRef.current.close();
      });

      socket.on("session-not-found", () => {
        setError("Invalid or expired code");
        setStatus("error");
      });

      socket.on("public-key", async (senderPub) => {
        const { keyPair, publicJwk } = await generateECDHKeyPair();
        keyPairRef.current = keyPair;

        socket.emit("public-key", publicJwk);

        const { aesKey, aesKeyRaw } = await deriveAESKey(
          keyPair.privateKey,
          senderPub
        );

        aesKeyRef.current = aesKey;
        aesKeyRawRef.current = aesKeyRaw;

        // Try WebTransport if supported
        if (!!window.WebTransport) {
          try {
            const configResp = await getConfig();
            const { quicUrl } = configResp.data;
            if (quicUrl) {
              startQuicReceive({
                quicUrl,
                sessionCode: code,
                aesKeyRaw,
                onMeta: (msg) => {
                  setConnectionPath("webtransport");
                  onMessage({ data: JSON.stringify(msg) });
                },
                onChunk: (chunk) => {
                  setConnectionPath("webtransport");
                  onMessage({ data: chunk.buffer });
                },
                onDone: () => {
                  onMessage({ data: JSON.stringify({ type: "all-done" }) });
                },
                onError: (err) => {
                  console.warn("WebTransport receiver failed, relying on WebRTC:", err);
                }
              });
            }
          } catch (err) {
            console.warn("WebTransport receiver init failed:", err);
          }
        }
      });

      socket.on("signal", async (data) => {
        if (!data) return;
        if (data.type === "offer") {
          await setupPC(code, data.sdp);
        } else if (data.type === "ice") {
          if (!pcRef.current) iceQueueRef.current.push(data.candidate);
          else pcRef.current.addIceCandidate(data.candidate).catch(console.error);
        }
      });

      socket.emit("join-session", { code, role: "receiver" });
    } catch (e) {
      setError("Invalid or expired code");
      setStatus("error");
    }
  }

  // ---------------------------
  // SETUP PEER CONNECTION
  // ---------------------------
  async function setupPC(sessionCode, offer) {
    const pc = await setupReceiverPeerConnection({
      sessionCode,
      socket: socketRef.current,
      offer,
      onMessage,
      onConnectionStateChange: () => { },
      onPathChange: setConnectionPath,
      iceQueue: iceQueueRef.current,
    });

    pcRef.current = pc;
    setStatus("receiving");
  }

  // ---------------------------
  // ON MESSAGE
  // ---------------------------
  async function onMessage(event) {
    try {
      let data = event.data;

      // Control messages
      if (typeof data === "string") {
        let msg;
        try {
          msg = JSON.parse(data);
        } catch {
          return;
        }

        if (msg && msg.type === "file-meta") {
          filesMetaRef.current.push({
            name: msg.name,
            size: msg.size,
            mime: msg.mime || "application/octet-stream",
          });

          if (!summaryName) {
            setSummaryName(msg.name);
            setSummarySize(msg.size);
          }
          return;
        }

        if (msg && msg.type === "all-done") {
          transferDoneRef.current = true;
          finalizeDownload();
          return;
        }

        return;
      }

      // Binary chunk
      if (data instanceof Blob) data = await data.arrayBuffer();
      if (!(data instanceof ArrayBuffer)) return;

      if (!aesKeyRawRef.current) return;

      // Lazy init decrypt workers
      if (!decryptPoolRef.current) {
        const concurrency = navigator.hardwareConcurrency
          ? Math.min(4, navigator.hardwareConcurrency)
          : 2;

        decryptPoolRef.current = new WorkerPool(
          () => new Worker(new URL("../utils/decryptWorker.js", import.meta.url)),
          concurrency
        );
      }

      // Decrypt chunk
      const result = await decryptPoolRef.current.runJob(
        {
          type: "decrypt",
          aesKeyRaw: aesKeyRawRef.current,
          encryptedChunk: data,
        },
        [data]
      );

      const plain = new Uint8Array(result.decryptedChunk);
      receivedChunksRef.current.push(plain);
      receivedBytesRef.current += plain.byteLength;

      // Update progress
      const total = fileMetaRef.current?.size || summarySize;
      const pct = Math.round((receivedBytesRef.current / total) * 100);
      setProgress(Math.min(100, pct));

      // Speed estimation
      const now = Date.now();
      const dt = (now - lastTimestampRef.current) / 1000;

      if (dt >= 0.5) {
        const diff = receivedBytesRef.current - lastBytesRef.current;
        const rawSpeed = diff / dt;

        smoothSpeedRef.current =
          smoothSpeedRef.current === 0
            ? rawSpeed
            : smoothSpeedRef.current * 0.7 + rawSpeed * 0.3;

        const mbps = smoothSpeedRef.current / 1024 / 1024;
        if (mbps > 0.01) setSpeedText(`${mbps.toFixed(2)} MB/s`);

        const remain = total - receivedBytesRef.current;
        const eta = remain / smoothSpeedRef.current;
        if (eta > 3) setEtaText(`${Math.ceil(eta)}s remaining`);
        else setEtaText("Finalizing…");

        lastBytesRef.current = receivedBytesRef.current;
        lastTimestampRef.current = now;
      }
    } catch (err) {
      console.error("Receiver onMessage ERROR:", err);
      setError("Transfer failed: " + err.message);
      setStatus("error");
    }
  }

  // ---------------------------
  // FINALIZE DOWNLOAD
  // ---------------------------
  async function finalizeDownload() {
    // Fix: ensure tiny file arrives
    await new Promise((r) => setTimeout(r, 200));

    const chunks = receivedChunksRef.current;
    if (!chunks.length) {
      setError("No data received.");
      setStatus("error");
      return;
    }

    // Merge chunks
    let total = chunks.reduce((a, c) => a + c.byteLength, 0);
    const merged = new Uint8Array(total);
    let offset = 0;

    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }

    const meta = filesMetaRef.current[0] || {
      name: summaryName || "file",
      mime: "application/octet-stream",
    };

    const blob = new Blob([merged], { type: meta.mime });
    const link = URL.createObjectURL(blob);

    const a = document.createElement("a");
    a.href = link;
    a.download = meta.name;
    document.body.appendChild(a);
    a.click();
    a.remove();

    URL.revokeObjectURL(link);

    setProgress(100);
    setStatus("completed");

    if (pcRef.current) pcRef.current.close();
    if (socketRef.current) socketRef.current.disconnect();
    if (decryptPoolRef.current) decryptPoolRef.current.terminate();
  }

  // ---------------------------
  // CANCEL
  // ---------------------------
  const handleCancel = () => {
    if (socketRef.current) {
      socketRef.current.emit("transfer-cancel-receiver");
      socketRef.current.disconnect();
    }
    if (pcRef.current) pcRef.current.close();
    if (decryptPoolRef.current) decryptPoolRef.current.terminate();

    setStatus("idle");
    setCode("");
    setProgress(0);
    setSummaryName("");
    setSummarySize(0);
    setSpeedText("");
    setEtaText("");

    receivedChunksRef.current = [];
    filesMetaRef.current = [];
    fileMetaRef.current = null;
    receivedBytesRef.current = 0;

    iceQueueRef.current = [];
    transferDoneRef.current = false;
    smoothSpeedRef.current = 0;
  };

  // ---------------------------
  // RENDER UI
  // ---------------------------
  return (
    <div className="app-shell">
      <nav className="app-nav">
        <div className="app-logo">
          <div className="app-logo-circle">C</div>
          <span className="app-logo-text">CipherDrop</span>
        </div>
        <button onClick={goBackHome} className="app-back-button">
          ← Back
        </button>
      </nav>

      <main className="receiver-page-main">
        <div className="receiver-page-inner">
          <button onClick={goBackHome} className="receiver-back-link">
            ← Back to Home
          </button>

          <div className="receiver-card">
            <div className="receiver-card-header">
              <div className="receiver-lock-icon-circle">🔒</div>
              <h1>Receive Files</h1>
              <p>Enter the 6-digit code to receive encrypted files.</p>
            </div>

            {(status === "idle" || status === "error") && (
              <>
                {error && <div className="receiver-error-modern">{error}</div>}

                <input
                  className="receiver-code-input"
                  placeholder="Enter code"
                  maxLength={6}
                  value={code}
                  onChange={handleCodeChange}
                />

                <button
                  onClick={join}
                  disabled={code.length !== 6}
                  className="receiver-primary-btn"
                >
                  Retrieve Files
                </button>
              </>
            )}

            {(status === "waiting" || status === "receiving") && (
              <>
                <p>
                  <strong>Transfer:</strong> {summaryName}
                </p>
                <p>
                  <strong>Total:</strong> {formatBytes(summarySize)}
                </p>

                <p className="receiver-connection-path">
                  Connection:{" "}
                  <strong>{connectionPathLabel(connectionPath)}</strong>
                </p>

                {status === "receiving" && (
                  <>
                    <div className="receiver-progress-track-modern">
                      <div
                        className="receiver-progress-fill-modern"
                        style={{ width: `${progress}%` }}
                      ></div>
                    </div>
                    <p>{progress}% received</p>
                    <p>
                      {speedText} {etaText && " • " + etaText}
                    </p>
                  </>
                )}
              </>
            )}

            {status !== "idle" && (
              <button
                className="receiver-secondary-btn-modern"
                onClick={handleCancel}
              >
                {status === "completed" ? "Start Over" : "Cancel"}
              </button>
            )}
          </div>
        </div>
      </main>

      <footer>
        <p className="app-footer-text">
          CipherDrop uses WebRTC + AES-GCM for secure peer-to-peer transfer.
        </p>
      </footer>
    </div>
  );
}
