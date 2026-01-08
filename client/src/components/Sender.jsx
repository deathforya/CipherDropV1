// client/src/components/Sender.jsx

import React, { useState, useRef, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { createSession } from "../api/api";
import { generateECDHKeyPair, deriveAESKey } from "../utils/crypto";
import { getDynamicSettings } from "../utils/perf";
import { createSignalingSocket } from "../utils/signal";
import { setupSenderPeerConnection } from "../utils/senderConnection";
import { startQuicSend } from "../utils/quicSender";
import { getConfig } from "../api/api";
import { WorkerPool } from "../utils/workerPool";

const SESSION_DURATION = 3 * 60;
const MAX_TOTAL_SIZE = 1 * 1024 * 1024 * 1024;

const CHUNK_SIZES = {
  tiny: 32 * 1024,
  small: 64 * 1024,
  medium: 128 * 1024,
  large: 256 * 1024,
  xlarge: 512 * 1024,
};

const formatBytes = (bytes, decimals = 2) => {
  if (bytes === 0) return "0 Bytes";
  const k = 1024;
  const sizes = ["Bytes", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(decimals)) + " " + sizes[i];
};

const formatTime = (seconds) => {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
};

const connectionPathLabel = (path) => {
  if (path === "local") return "Direct (Local/LAN)";
  if (path === "stun") return "Direct (STUN P2P)";
  if (path === "turn") return "Relay (TURN)";
  if (path === "webtransport") return "High-Speed (WebTransport)";
  return "Detecting…";
};

export default function Sender() {
  const navigate = useNavigate();

  // UI state
  const [files, setFiles] = useState([]);
  const [code, setCode] = useState(null);
  const [status, setStatus] = useState("idle");
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [timeRemaining, setTimeRemaining] = useState(null);

  const [isDragging, setIsDragging] = useState(false);
  const [otpLocked, setOtpLocked] = useState(false);
  const [sessionCreatedAt, setSessionCreatedAt] = useState(null);

  const [currentSpeed, setCurrentSpeed] = useState(0);
  const [eta, setEta] = useState(null);

  const [connectionPath, setConnectionPath] = useState("detecting");
  const connectionPathRef = useRef("detecting");

  const [currentChunkSizeLabel, setCurrentChunkSizeLabel] = useState("Adaptive");

  // Core refs
  const socketRef = useRef(null);
  const pcRef = useRef(null);
  const dataChannelRef = useRef(null);

  const keyPairRef = useRef(null);
  const aesKeyRef = useRef(null);
  const aesKeyRawRef = useRef(null);

  const totalBytesRef = useRef(0);
  const sentBytesRef = useRef(0);

  const speedTimerRef = useRef(null);
  const lastBytesRef = useRef(0);
  const lastTimeRef = useRef(Date.now());

  const encryptPoolRef = useRef(null);

  // Perf tuning
  const { highWaterMark, lowWaterMark, isMobile, chunkSizeInitial } =
    getDynamicSettings();

  const HIGH_WATER_MARK =
    highWaterMark || (isMobile ? 512 * 1024 : 2 * 1024 * 1024);
  const LOW_WATER_MARK =
    lowWaterMark || (isMobile ? 128 * 1024 : 512 * 1024);

  const chunkSizeRef = useRef(chunkSizeInitial || CHUNK_SIZES.medium);

  const goBackHome = () => navigate("/");

  const getTotalSize = (fileList) =>
    fileList.reduce((sum, f) => sum + f.size, 0);

  // ---------------------------
  // FILE REMOVE + CLEAR ALL
  // ---------------------------
  const removeFile = (name) => {
    setFiles((prev) => prev.filter((f) => f.name !== name));
    setError("");
    setProgress(0);
    totalBytesRef.current = getTotalSize(
      files.filter((f) => f.name !== name)
    );
    sentBytesRef.current = 0;
    setCurrentSpeed(0);
    setEta(null);
  };

  const clearAllFiles = () => {
    setFiles([]);
    setError("");
    setProgress(0);
    totalBytesRef.current = 0;
    sentBytesRef.current = 0;
    setCurrentSpeed(0);
    setEta(null);
  };

  // Timer logic
  useEffect(() => {
    let interval;
    if (
      code &&
      status !== "idle" &&
      status !== "completed" &&
      status !== "error"
    ) {
      interval = setInterval(() => {
        if (otpLocked) return;
        const createdAt = sessionCreatedAt || Date.now();
        const elapsed = Math.floor((Date.now() - createdAt) / 1000);
        const remaining = Math.max(0, SESSION_DURATION - elapsed);
        setTimeRemaining(remaining);

        if (remaining === 0) {
          setError("Session expired! Generate a new code.");
          setStatus("expired");
          if (pcRef.current) pcRef.current.close();
          if (socketRef.current) socketRef.current.disconnect();
          clearInterval(interval);
        }
      }, 1000);
    }
    return () => clearInterval(interval);
  }, [code, status, sessionCreatedAt, otpLocked]);

  // Chunk size label update
  const updateChunkSizeLabel = (size) => {
    if (size <= CHUNK_SIZES.tiny) setCurrentChunkSizeLabel("32 KB");
    else if (size <= CHUNK_SIZES.small) setCurrentChunkSizeLabel("64 KB");
    else if (size <= CHUNK_SIZES.medium) setCurrentChunkSizeLabel("128 KB");
    else if (size <= CHUNK_SIZES.large) setCurrentChunkSizeLabel("256 KB");
    else setCurrentChunkSizeLabel("512 KB");
  };

  // Dynamic chunk adjust
  const adjustChunkSize = (speedBps) => {
    if (!speedBps || !isFinite(speedBps)) return;

    const speedMBps = speedBps / (1024 * 1024);
    let current = chunkSizeRef.current;
    let next = current;

    // Adaptive tuning
    if (speedMBps > 20 && current < CHUNK_SIZES.xlarge) next = CHUNK_SIZES.xlarge;
    else if (speedMBps > 10 && current < CHUNK_SIZES.large) next = CHUNK_SIZES.large;
    else if (speedMBps < 3 && current > CHUNK_SIZES.small) next = CHUNK_SIZES.small;
    else if (speedMBps < 1 && current > CHUNK_SIZES.tiny) next = CHUNK_SIZES.tiny;

    // TURN cap = 128 KB (critical fix)
    const path = connectionPathRef.current;
    if (path === "turn" && next > CHUNK_SIZES.medium) next = CHUNK_SIZES.medium;

    if (isMobile && next > CHUNK_SIZES.medium) next = CHUNK_SIZES.medium;

    if (next !== current) {
      chunkSizeRef.current = next;
      updateChunkSizeLabel(next);
    }
  };

  // Speed monitor
  const startSpeedMonitor = () => {
    clearInterval(speedTimerRef.current);
    lastBytesRef.current = sentBytesRef.current;
    lastTimeRef.current = Date.now();

    speedTimerRef.current = setInterval(() => {
      const now = Date.now();
      const dt = (now - lastTimeRef.current) / 1000;
      const sent = sentBytesRef.current - lastBytesRef.current;

      if (dt > 0) {
        const speedBps = sent / dt;
        setCurrentSpeed(speedBps);

        const remaining = totalBytesRef.current - sentBytesRef.current;
        if (speedBps > 0 && remaining > 0) {
          setEta(formatTime(Math.ceil(remaining / speedBps)));
        } else {
          setEta(null);
        }

        adjustChunkSize(speedBps);
      }

      lastBytesRef.current = sentBytesRef.current;
      lastTimeRef.current = now;
    }, 1000);
  };

  const stopSpeedMonitor = () => {
    clearInterval(speedTimerRef.current);
    setCurrentSpeed(0);
    setEta(null);
  };

  const resetAll = () => {
    stopSpeedMonitor();

    if (pcRef.current) pcRef.current.close();
    if (socketRef.current) socketRef.current.disconnect();
    if (encryptPoolRef.current) {
      encryptPoolRef.current.terminate();
      encryptPoolRef.current = null;
    }

    setStatus("idle");
    setFiles([]);
    setCode(null);
    setProgress(0);
    setError("");
    setTimeRemaining(null);
    setOtpLocked(false);

    connectionPathRef.current = "detecting";
    setConnectionPath("detecting");

    totalBytesRef.current = 0;
    sentBytesRef.current = 0;

    chunkSizeRef.current = chunkSizeInitial || CHUNK_SIZES.medium;
    updateChunkSizeLabel(chunkSizeRef.current);
  };

  // ---------------------------
  // START SESSION
  // ---------------------------
  async function startSession() {
    if (!files.length) {
      setError("Select at least one file.");
      return;
    }

    const totalSize = getTotalSize(files);
    if (totalSize > MAX_TOTAL_SIZE) {
      setError("Total size exceeds 1GB limit!");
      return;
    }

    if (["expired", "error", "completed"].includes(status)) {
      resetAll();
    }

    try {
      setStatus("waiting");
      setError("");

      const displayName =
        files.length === 1 ? files[0].name : `${files.length} files`;

      const displayType =
        files.length === 1 ? files[0].type : "application/octet-stream";

      const response = await createSession({
        fileName: displayName,
        size: totalSize,
        type: displayType,
      });

      const { code: sessionCode } = response.data;
      setCode(sessionCode);
      setSessionCreatedAt(Date.now());

      totalBytesRef.current = totalSize;
      sentBytesRef.current = 0;

      updateChunkSizeLabel(chunkSizeRef.current);

      const BACKEND_URL =
        process.env.REACT_APP_BACKEND_URL || "http://localhost:5000";

      socketRef.current = createSignalingSocket(BACKEND_URL);

      socketRef.current.emit("join-session", {
        code: sessionCode,
        role: "sender",
      });

      socketRef.current.on("session-ready", async () => {
        const { keyPair, publicJwk } = await generateECDHKeyPair();
        keyPairRef.current = keyPair;

        socketRef.current.emit("public-key", publicJwk);
      });

      socketRef.current.on("transfer-cancel-receiver", () => {
        setError("Receiver cancelled the transfer.");
        setStatus("error");
        stopSpeedMonitor();
      });

      socketRef.current.on("public-key", async (remoteKey) => {
        const { aesKey, aesKeyRaw } = await deriveAESKey(
          keyPairRef.current.privateKey,
          remoteKey
        );

        aesKeyRef.current = aesKey;
        aesKeyRawRef.current = aesKeyRaw;

        setStatus("connected");

        // Try WebTransport first
        const canUseWT = !!window.WebTransport;
        let wtError = null;

        if (canUseWT) {
          try {
            const configResp = await getConfig();
            const { quicUrl } = configResp.data;

            if (quicUrl) {
              setStatus("transferring");
              setConnectionPath("webtransport");
              connectionPathRef.current = "webtransport";
              startSpeedMonitor();

              await startQuicSend({
                quicUrl,
                sessionCode,
                files,
                aesKeyRaw: aesKeyRawRef.current,
                onProgress: (sent, total) => {
                  sentBytesRef.current = sent;
                  setProgress(Math.round((sent / total) * 100));
                },
                onDone: () => {
                  setStatus("completed");
                  setProgress(100);
                  stopSpeedMonitor();
                },
                onError: (err) => {
                  console.warn("WebTransport failed, falling back to WebRTC:", err);
                  wtError = err;
                  // Fallback to WebRTC
                  setupWebRTC(sessionCode);
                }
              });
              return; // WebTransport succeeded
            }
          } catch (err) {
            console.warn("WebTransport config/init failed:", err);
            wtError = err;
          }
        }

        // WebRTC Fallback
        console.log("ℹ️ WebRTC Fallback triggered");
        await setupWebRTC(sessionCode);
      });

      socketRef.current.on("signal", async (data) => {
        if (!data) return;

        if (data.type === "answer") {
          if (pcRef.current) {
            await pcRef.current.setRemoteDescription(
              new RTCSessionDescription(data.sdp)
            );
          }
        } else if (data.type === "ice") {
          if (pcRef.current) {
            try {
              await pcRef.current.addIceCandidate(data.candidate);
            } catch (err) {
              console.warn("Failed to add ICE:", err);
            }
          }
        }
      });

      socketRef.current.on("session-not-found", () => {
        setError("Session not found or expired.");
        setStatus("error");
      });
    } catch (err) {
      setError(err.message || "Failed to create session");
      setStatus("error");
    }
  }

  // ---------------------------
  // SETUP WEBRTC
  // ---------------------------
  async function setupWebRTC(sessionCode) {
    try {
      const { pc, channel } = await setupSenderPeerConnection({
        sessionCode,
        socket: socketRef.current,
        onChannelOpen: (dc) => {
          dataChannelRef.current = dc;

          setOtpLocked(true);
          setTimeRemaining(null);
          setStatus("transferring");

          if (!aesKeyRef.current || !aesKeyRawRef.current) {
            setError("AES key missing at channel open");
            setStatus("error");
            return;
          }

          if (!encryptPoolRef.current) {
            const cores = navigator.hardwareConcurrency || 2;
            const concurrency = Math.min(4, Math.max(2, cores));

            encryptPoolRef.current = new WorkerPool(
              () =>
                new Worker(
                  new URL("../utils/encryptWorker.js", import.meta.url)
                ),
              concurrency
            );
          }

          startSpeedMonitor();

          sendAllFiles(dc)
            .then(() => stopSpeedMonitor())
            .catch((err) => {
              setError(err.message || "Transfer failed");
              setStatus("error");
              stopSpeedMonitor();
            });
        },
        onChannelMessage: (e) => console.log("Sender received:", e.data),
        onChannelError: (err) => {
          setError("DataChannel error: " + err.message);
          setStatus("error");
          stopSpeedMonitor();
        },
        onChannelClose: () => {
          if (status === "transferring") setStatus("completed");
        },
        onConnectionStateChange: (state) => {
          console.log("PC state:", state);
        },
        onPathChange: (path) => {
          connectionPathRef.current = path;
          setConnectionPath(path);

          // TURN detected → hard cap 128 KB
          if (path === "turn") {
            chunkSizeRef.current = CHUNK_SIZES.medium;
            updateChunkSizeLabel(CHUNK_SIZES.medium);
          }
        },
      });

      pcRef.current = pc;
    } catch (err) {
      setError(err.message || "WebRTC setup failed");
      setStatus("error");
    }
  }

  // ---------------------------
  // SEND FILES
  // ---------------------------
  async function sendAllFiles(channel) {
    try {
      channel.binaryType = "arraybuffer";
      channel.bufferedAmountLowThreshold = LOW_WATER_MARK;

      const waitForDrain = () =>
        new Promise((resolve) => {
          if (channel.bufferedAmount <= LOW_WATER_MARK) return resolve();
          channel.onbufferedamountlow = () => resolve();
        });

      const updateProgress = (bytes) => {
        sentBytesRef.current += bytes;
        const pct = Math.round(
          (sentBytesRef.current / totalBytesRef.current) * 100
        );
        setProgress(Math.min(100, pct));
      };

      const sendPacket = async (packet, plainBytes) => {
        if (channel.readyState !== "open") throw new Error("Channel closed");

        if (packet instanceof Blob) packet = await packet.arrayBuffer();

        channel.send(packet);
        updateProgress(plainBytes);

        if (channel.bufferedAmount > HIGH_WATER_MARK) {
          await waitForDrain();
        }
      };

      for (const file of files) {
        channel.send(
          JSON.stringify({
            type: "file-meta",
            name: file.name,
            size: file.size,
            mime: file.type || "application/octet-stream",
          })
        );

        let offset = 0;

        while (offset < file.size) {
          const size = chunkSizeRef.current;
          const end = Math.min(offset + size, file.size);
          const chunk = file.slice(offset, end);
          const buffer = await chunk.arrayBuffer();

          const result = await encryptPoolRef.current.runJob(
            {
              type: "encrypt",
              aesKeyRaw: aesKeyRawRef.current,
              plainChunk: buffer,
            },
            [buffer]
          );

          let encrypted = result.encryptedChunk;
          if (encrypted instanceof Blob) {
            encrypted = await encrypted.arrayBuffer();
          }

          await sendPacket(encrypted, end - offset);

          offset = end;
        }
      }

      channel.send(JSON.stringify({ type: "all-done", done: true }));
      setStatus("completed");
      setProgress(100);
    } catch (err) {
      console.error("sendAllFiles error:", err);
      throw err;
    }
  }

  // Drag & Drop
  const handleFileSelect = (e) => {
    const selected = Array.from(e.target.files || []);
    if (selected.length) {
      setFiles(selected);
      setError("");
      setProgress(0);
    }
  };

  const handleDragOver = (e) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = () => setIsDragging(false);

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragging(false);
    const dropped = Array.from(e.dataTransfer.files || []);
    if (dropped.length) {
      setFiles(dropped);
      setError("");
      setProgress(0);
    }
  };

  // Cancel
  const handleCancel = () => {
    if (socketRef.current) {
      socketRef.current.emit("transfer-cancel-sender");
    }
    resetAll();
  };

  const totalSizeBytes = getTotalSize(files);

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

      <main className="sender-page-main">
        <div className="sender-page-inner">
          <h1 className="sender-heading">Send Files Securely</h1>
          <p className="sender-subtitle">Files are encrypted end-to-end.</p>

          {(status === "idle" ||
            status === "expired" ||
            status === "error" ||
            status === "completed") && (
              <>
                <div
                  onDragOver={handleDragOver}
                  onDragLeave={handleDragLeave}
                  onDrop={handleDrop}
                  className={
                    "sender-upload-box " +
                    (isDragging ? "sender-upload-box-hover" : "")
                  }
                >
                  <input
                    type="file"
                    multiple
                    onChange={handleFileSelect}
                    className="sender-upload-input"
                  />

                  <div className="sender-upload-content">
                    <div className="sender-upload-icon-circle">↑</div>
                    <h2 className="sender-upload-title">Drag & drop files</h2>
                    <p className="sender-upload-text">or click to browse</p>
                    <p className="sender-upload-meta">
                      Max 1GB • Fully encrypted
                    </p>
                    <p className="sender-upload-meta">
                      Adaptive chunk: <strong>{currentChunkSizeLabel}</strong>
                    </p>
                  </div>
                </div>

                {files.length > 0 && (
                  <div className="sender-file-section">
                    <h3 className="sender-file-title">
                      Selected Files ({files.length})
                    </h3>

                    <div className="sender-multi-file-list">
                      {files.map((f) => (
                        <div key={f.name} className="sender-file-card">
                          <div className="sender-file-icon">
                            {(f.name.split(".").pop() || "FILE")
                              .toUpperCase()
                              .slice(0, 3)}
                          </div>

                          <div className="sender-file-info">
                            <p className="sender-file-name">{f.name}</p>
                            <p className="sender-file-size">
                              {formatBytes(f.size)}
                            </p>
                          </div>

                          {/* REMOVE FILE */}
                          <button
                            className="sender-file-remove"
                            onClick={() => removeFile(f.name)}
                          >
                            ✕
                          </button>
                        </div>
                      ))}
                    </div>

                    <p className="sender-file-total">
                      Total size: <strong>{formatBytes(totalSizeBytes)}</strong>
                    </p>

                    {/* CLEAR ALL BUTTON */}
                    <button
                      onClick={clearAllFiles}
                      className="sender-clear-btn"
                    >
                      Clear All Files
                    </button>

                    <button
                      onClick={startSession}
                      disabled={!files.length}
                      className="sender-primary-btn"
                    >
                      Create Secure Link
                    </button>
                  </div>
                )}

                {error && (
                  <div className="sender-error-modern">{error}</div>
                )}
              </>
            )}

          {code && status !== "idle" && !otpLocked && (
            <div className="sender-code-box-modern">
              <p>Share this code with the receiver:</p>
              <p className="sender-code-modern">{code}</p>
            </div>
          )}

          {!otpLocked &&
            code &&
            status !== "idle" &&
            status !== "completed" &&
            status !== "expired" &&
            timeRemaining !== null && (
              <div className="sender-timer">
                <p>
                  Code expires in:{" "}
                  <strong>{formatTime(timeRemaining)}</strong>
                </p>
              </div>
            )}

          {code && (
            <p className="sender-connection-path">
              Connection:{" "}
              <strong>{connectionPathLabel(connectionPath)}</strong>
            </p>
          )}

          {/* TRANSFER UI */}
          {status === "transferring" && (
            <div className="sender-progress-modern">
              <p>
                Sending: {formatBytes(sentBytesRef.current)} /{" "}
                {formatBytes(totalBytesRef.current)}
              </p>

              <div className="sender-progress-track">
                <div
                  className="sender-progress-fill-modern"
                  style={{ width: `${progress}%` }}
                />
              </div>

              <p>{progress}% Complete</p>

              {currentSpeed > 0 && (
                <div className="transfer-speed-box">
                  <p>
                    Speed: {formatBytes(currentSpeed)}/s{" "}
                    {eta && `• ETA: ${eta}`}
                  </p>
                </div>
              )}

              <button onClick={handleCancel} className="sender-secondary-btn">
                Cancel
              </button>
            </div>
          )}

          {status === "completed" && (
            <div className="sender-success-modern">
              ✅ Files sent successfully!
            </div>
          )}

          {status !== "idle" &&
            status !== "completed" &&
            status !== "expired" &&
            status !== "transferring" && (
              <button onClick={handleCancel} className="sender-secondary-btn">
                Cancel
              </button>
            )}
        </div>
      </main>
    </div>
  );
}
