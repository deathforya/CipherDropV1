import React, { useState, useRef, useEffect, useCallback } from "react";
import io from "socket.io-client";
import { API_URL, createSession } from "../api/api";
import {
  CHUNK_SIZE,
  generateECDHKeyPair,
  deriveAESKey,
  deriveSafetyCode,
} from "../utils/crypto";
import { createCryptoWorkerPool } from "../utils/cryptoWorkerPool";
import {
  resolveIceConfig,
  resolveRelayIceConfig,
  createPeerConnection,
  sendWithBackpressure,
  detectConnectionMode,
} from "../utils/webrtc";
import { formatBytes, formatSpeed, formatDuration } from "../utils/format";

const MAX_FILE_SIZE_BYTES = 1024 * 1024 * 1024; // 1 GB
const DEFAULT_SESSION_DURATION = 3 * 60; // 3 minutes in seconds

export default function Sender({ onBack, onSessionCreated, sessionCreatedAt }) {
  const [file, setFile] = useState(null);
  const [code, setCode] = useState(null);
  const [status, setStatus] = useState("idle");
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [timeRemaining, setTimeRemaining] = useState(null);
  const [safetyCode, setSafetyCode] = useState("");
  const [connectionMode, setConnectionMode] = useState("");
  const [transferStats, setTransferStats] = useState({ speed: "", eta: "" });
  const [copiedType, setCopiedType] = useState("");
  const [isDragging, setIsDragging] = useState(false);

  const statusRef = useRef("idle");
  const socketRef = useRef(null);
  const pcRef = useRef(null);
  const dataChannelRef = useRef(null);
  const aesKeyRef = useRef(null);
  const workerPoolRef = useRef(null);
  const keyPairRef = useRef(null);
  const localPubJwkRef = useRef(null);
  const iceQueueRef = useRef([]);
  const remoteDescSetRef = useRef(false);
  const webrtcStartedRef = useRef(false);
  const doneSentRef = useRef(false);
  const cancelledRef = useRef(false);
  const sessionCodeRef = useRef(null);
  const fileInputRef = useRef(null);
  const sessionDurationRef = useRef(DEFAULT_SESSION_DURATION);
  const ackTimeoutRef = useRef(null);
  const fallbackTimerRef = useRef(null);
  const iceConfigRef = useRef(null);
  const attemptRef = useRef(0);
  const currentModeRef = useRef("direct");
  const directRetryUsedRef = useRef(false);
  const connectedOnceRef = useRef(false);

  const updateStatus = useCallback((nextStatus) => {
    statusRef.current = nextStatus;
    setStatus(nextStatus);
  }, []);

  const cleanupConnections = useCallback((emitCleanup = true) => {
    cancelledRef.current = true;
    if (ackTimeoutRef.current) {
      clearTimeout(ackTimeoutRef.current);
      ackTimeoutRef.current = null;
    }
    if (fallbackTimerRef.current) {
      clearTimeout(fallbackTimerRef.current);
      fallbackTimerRef.current = null;
    }
    if (dataChannelRef.current) {
      try {
        dataChannelRef.current.close();
      } catch {
        // Ignore close errors
      }
      dataChannelRef.current = null;
    }
    if (pcRef.current) {
      try {
        pcRef.current.close();
      } catch {
        // Ignore close errors
      }
      pcRef.current = null;
    }
    if (socketRef.current) {
      if (emitCleanup && sessionCodeRef.current) {
        try {
          socketRef.current.emit("cleanup-session", {
            code: sessionCodeRef.current,
          });
        } catch {
          // Ignore emit errors
        }
      }
      socketRef.current.disconnect();
      socketRef.current = null;
    }
    if (workerPoolRef.current) {
      workerPoolRef.current.terminate();
      workerPoolRef.current = null;
    }
    aesKeyRef.current = null;
    keyPairRef.current = null;
    localPubJwkRef.current = null;
    iceQueueRef.current = [];
    remoteDescSetRef.current = false;
    webrtcStartedRef.current = false;
    doneSentRef.current = false;
    iceConfigRef.current = null;
    attemptRef.current = 0;
    currentModeRef.current = "direct";
    directRetryUsedRef.current = false;
    connectedOnceRef.current = false;
  }, []);

  // Ensure connections close if user navigates away
  useEffect(() => {
    return () => {
      cleanupConnections(true);
    };
  }, [cleanupConnections]);

  // Countdown timer while waiting for receiver / transfer
  useEffect(() => {
    const active =
      code &&
      status !== "idle" &&
      status !== "completed" &&
      status !== "expired" &&
      status !== "error";

    if (!active) return undefined;

    const startTime = sessionCreatedAt || Date.now();
    const duration = sessionDurationRef.current;

    const tick = () => {
      const elapsed = Math.floor((Date.now() - startTime) / 1000);
      const remaining = Math.max(0, duration - elapsed);
      setTimeRemaining(remaining);

      if (remaining === 0 && statusRef.current !== "transferring") {
        setError("Session expired! Please create a new secure link.");
        updateStatus("expired");
        cleanupConnections(true);
      }
    };

    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [code, status, sessionCreatedAt, cleanupConnections, updateStatus]);

  async function sendFile(channel, targetFile) {
    const totalBytes = targetFile.size;
    const totalChunks = Math.ceil(totalBytes / CHUNK_SIZE);
    const pool =
      workerPoolRef.current || (await createCryptoWorkerPool(aesKeyRef.current));
    workerPoolRef.current = pool;

    const windowSize = Math.max(2, pool.size * 2);
    const startTime = Date.now();
    let sentBytes = 0;
    let lastUiUpdate = 0;

    const encryptSliceAt = async (chunkIdx) => {
      const offset = chunkIdx * CHUNK_SIZE;
      const slice = targetFile.slice(offset, Math.min(offset + CHUNK_SIZE, totalBytes));
      const buffer = await slice.arrayBuffer();
      const frame = await pool.encrypt(buffer);
      return { size: slice.size, frame };
    };

    const inFlight = new Map();
    let nextReadIdx = 0;

    try {
      while (nextReadIdx < totalChunks && nextReadIdx < windowSize) {
        inFlight.set(nextReadIdx, encryptSliceAt(nextReadIdx));
        nextReadIdx++;
      }

      for (let sendIdx = 0; sendIdx < totalChunks; sendIdx++) {
        if (cancelledRef.current) return;

        const { size, frame } = await inFlight.get(sendIdx);
        inFlight.delete(sendIdx);

        if (nextReadIdx < totalChunks && !cancelledRef.current) {
          inFlight.set(nextReadIdx, encryptSliceAt(nextReadIdx));
          nextReadIdx++;
        }

        if (cancelledRef.current) return;
        await sendWithBackpressure(channel, frame);

        sentBytes += size;
        const now = Date.now();
        if (now - lastUiUpdate >= 150 || sentBytes === totalBytes) {
          lastUiUpdate = now;
          const pct = totalBytes === 0 ? 100 : Math.min(100, Math.round((sentBytes / totalBytes) * 100));
          const elapsedSec = (now - startTime) / 1000;
          const bytesPerSec = elapsedSec > 0.2 ? sentBytes / elapsedSec : 0;
          const remainingBytes = totalBytes - sentBytes;
          const etaSec = bytesPerSec > 0 ? remainingBytes / bytesPerSec : 0;

          setProgress(pct);
          setTransferStats({
            speed: formatSpeed(bytesPerSec),
            eta: bytesPerSec > 0 && remainingBytes > 0 ? formatDuration(etaSec) : "",
          });
        }
      }
    } finally {
      // Prevent unhandled promise rejections if loop exits early on error/cancel
      for (const pendingPromise of inFlight.values()) {
        pendingPromise.catch(() => {});
      }
      inFlight.clear();
    }

    if (cancelledRef.current) return;

    await sendWithBackpressure(
      channel,
      JSON.stringify({
        type: "done",
        totalBytes,
        totalChunks,
      })
    );
    doneSentRef.current = true;
    setProgress(100);
    setTransferStats((prev) => ({ ...prev, eta: "" }));

    // Fallback completion if receiver closes channel cleanly before ack arrives
    ackTimeoutRef.current = setTimeout(() => {
      if (statusRef.current === "transferring") {
        updateStatus("completed");
        cleanupConnections(true);
      }
    }, 5000);
  }

  async function escalateConnection(sessionCode, targetFile) {
    if (cancelledRef.current || connectedOnceRef.current) return;

    if (!directRetryUsedRef.current) {
      directRetryUsedRef.current = true;
      await startWebRtcAttempt(sessionCode, targetFile, {
        mode: "direct",
      });
      return;
    }

    if (currentModeRef.current !== "relay") {
      await startWebRtcAttempt(sessionCode, targetFile, {
        mode: "relay",
      });
      return;
    }

    setError(
      "Could not connect to the receiver. Check both devices’ network connections and try again."
    );
    updateStatus("error");
    cleanupConnections(true);
  }

  async function startWebRtcAttempt(sessionCode, targetFile, { mode }) {
    if (cancelledRef.current || connectedOnceRef.current) return;

    if (fallbackTimerRef.current) {
      clearTimeout(fallbackTimerRef.current);
      fallbackTimerRef.current = null;
    }

    const attempt = ++attemptRef.current;
    currentModeRef.current = mode;

    try {
      if (!iceConfigRef.current) {
        iceConfigRef.current = await resolveIceConfig();
      }
      const iceConfig = mode === "relay"
        ? await resolveRelayIceConfig(socketRef.current, sessionCode, iceConfigRef.current)
        : iceConfigRef.current;
      if (cancelledRef.current || connectedOnceRef.current || attempt !== attemptRef.current) return;
      if (mode === "relay" && !iceConfig.hasTurn) {
        setError("The direct connection failed and a relay is unavailable. Try another network.");
        updateStatus("error");
        cleanupConnections(true);
        return;
      }

      const { stunOnlyServers, allIceServers } = iceConfig;
      let offerSent = false;
      const pendingLocalCandidates = [];
      const sendCandidate = (candidate) => {
        socketRef.current?.emit("signal", {
          code: sessionCode,
          payload: { type: "ice", candidate, attempt },
        });
      };
      if (dataChannelRef.current) {
        try {
          dataChannelRef.current.close();
        } catch {
          // Ignore
        }
        dataChannelRef.current = null;
      }
      if (pcRef.current) {
        try {
          pcRef.current.close();
        } catch {
          // Ignore
        }
        pcRef.current = null;
      }

      remoteDescSetRef.current = false;
      iceQueueRef.current = [];

      const iceServers = mode === "relay" ? allIceServers : stunOnlyServers;
      const pc = createPeerConnection(
        () => {},
        ({ type, candidate, state }) => {
          if (attempt !== attemptRef.current || cancelledRef.current) return;
          if (type === "ice") {
            if (offerSent) sendCandidate(candidate);
            else pendingLocalCandidates.push(candidate);
          } else if (type === "state" || type === "iceState") {
            if (state === "failed" && !connectedOnceRef.current) {
              escalateConnection(sessionCode, targetFile);
            } else if (
              type === "state" &&
              state === "failed" &&
              connectedOnceRef.current &&
              statusRef.current !== "completed"
            ) {
              setError("Peer-to-peer connection lost during transfer.");
              updateStatus("error");
              cleanupConnections(true);
            }
          }
        },
        iceServers
      );
      pcRef.current = pc;

      const channel = pc.createDataChannel("file", { ordered: true });
      channel.binaryType = "arraybuffer";
      dataChannelRef.current = channel;

      channel.onopen = () => {
        if (attempt !== attemptRef.current || cancelledRef.current) return;
        if (fallbackTimerRef.current) {
          clearTimeout(fallbackTimerRef.current);
          fallbackTimerRef.current = null;
        }
        connectedOnceRef.current = true;

        if (!aesKeyRef.current) {
          setError("Encryption key missing at channel open.");
          updateStatus("error");
          return;
        }

        detectConnectionMode(pc).then((label) => {
          if (label && !cancelledRef.current) {
            setConnectionMode(label);
          }
        });

        updateStatus("transferring");
        sendFile(channel, targetFile).catch((err) => {
          if (!cancelledRef.current && statusRef.current !== "completed") {
            setError(err.message || "Transfer failed");
            updateStatus("error");
          }
        });
      };

      channel.onmessage = (event) => {
        if (typeof event.data !== "string") return;
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === "ack") {
            updateStatus("completed");
            setProgress(100);
            cleanupConnections(true);
          }
        } catch {
          // Ignore non-JSON control messages
        }
      };

      channel.onerror = () => {
        if (attempt !== attemptRef.current) return;
        if (!cancelledRef.current && statusRef.current !== "completed" && connectedOnceRef.current) {
          setError("DataChannel error during transfer.");
          updateStatus("error");
        }
      };

      channel.onclose = () => {
        if (attempt !== attemptRef.current) return;
        if (statusRef.current === "transferring" && !cancelledRef.current) {
          if (doneSentRef.current) {
            updateStatus("completed");
            cleanupConnections(true);
          } else {
            setError("Connection closed before transfer completed.");
            updateStatus("error");
          }
        }
      };

      // Relay negotiation also needs time for the receiver to fetch its credentials.
      fallbackTimerRef.current = setTimeout(() => {
        if (!connectedOnceRef.current && attempt === attemptRef.current && !cancelledRef.current) {
          escalateConnection(sessionCode, targetFile);
        }
      }, mode === "relay" ? 25000 : 7000);

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      if (attempt !== attemptRef.current || cancelledRef.current) return;

      socketRef.current?.emit("signal", {
        code: sessionCode,
        payload: {
          type: "offer",
          sdp: pc.localDescription,
          mode,
          attempt,
        },
      });
      offerSent = true;
      pendingLocalCandidates.forEach(sendCandidate);
    } catch (err) {
      setError(err.message || "Failed to initialize peer connection");
      updateStatus("error");
    }
  }

  async function setupWebRTC(sessionCode, targetFile) {
    if (webrtcStartedRef.current) return;
    webrtcStartedRef.current = true;
    await startWebRtcAttempt(sessionCode, targetFile, {
      mode: "direct",
    });
  }

  async function startSession() {
    if (!file) {
      setError("Select a file first!");
      return;
    }

    cleanupConnections(false);
    cancelledRef.current = false;

    try {
      updateStatus("creating");
      setError("");
      setProgress(0);
      setSafetyCode("");
      setConnectionMode("");
      setTransferStats({ speed: "", eta: "" });

      const response = await createSession({
        fileName: file.name,
        size: file.size,
        type: file.type,
      });

      const { code: sessionCode, expiresInMs } = response.data;
      if (expiresInMs) {
        sessionDurationRef.current = Math.floor(expiresInMs / 1000);
      }

      sessionCodeRef.current = sessionCode;
      setCode(sessionCode);
      onSessionCreated?.(Date.now());
      updateStatus("waiting");

      const socket = io(API_URL, {
        transports: ["websocket", "polling"],
        reconnection: true,
        reconnectionAttempts: 5,
        timeout: 25000,
      });
      socketRef.current = socket;

      socket.on("session-ready", async () => {
        if (keyPairRef.current) return; // Guard against duplicate emits
        try {
          const { keyPair, publicJwk } = await generateECDHKeyPair();
          keyPairRef.current = keyPair;
          localPubJwkRef.current = publicJwk;
          socket.emit("public-key", { code: sessionCode, publicKey: publicJwk });
        } catch (err) {
          setError("Web Crypto key generation failed: " + err.message);
          updateStatus("error");
        }
      });

      socket.on("public-key", async (remotePublicKey) => {
        if (!keyPairRef.current || aesKeyRef.current) return;
        try {
          aesKeyRef.current = await deriveAESKey(
            keyPairRef.current.privateKey,
            remotePublicKey
          );
          const pool = await createCryptoWorkerPool(aesKeyRef.current);
          if (cancelledRef.current) {
            pool.terminate();
            return;
          }
          workerPoolRef.current = pool;
          const derivedCode = await deriveSafetyCode(
            localPubJwkRef.current,
            remotePublicKey
          );
          if (cancelledRef.current) return;
          setSafetyCode(derivedCode);
          updateStatus("connected");
          await setupWebRTC(sessionCode, file);
        } catch (err) {
          setError("Key exchange failed: " + err.message);
          updateStatus("error");
        }
      });

      socket.on("signal", async (data) => {
        if (!data) return;
        if (data.attempt && data.attempt !== attemptRef.current) return;

        if (data.type === "answer") {
          if (!pcRef.current) return;
          try {
            await pcRef.current.setRemoteDescription(
              new RTCSessionDescription(data.sdp)
            );
            remoteDescSetRef.current = true;

            while (iceQueueRef.current.length > 0) {
              const candidate = iceQueueRef.current.shift();
              await pcRef.current.addIceCandidate(candidate).catch(console.error);
            }
          } catch (err) {
            console.error("Failed setting remote description:", err);
          }
        } else if (data.type === "ice") {
          if (!remoteDescSetRef.current || !pcRef.current) {
            iceQueueRef.current.push(data.candidate);
          } else {
            pcRef.current.addIceCandidate(data.candidate).catch(console.error);
          }
        }
      });

      socket.on("peer-disconnected", () => {
        if (statusRef.current !== "completed" && statusRef.current !== "idle") {
          if (doneSentRef.current) {
            updateStatus("completed");
            cleanupConnections(true);
            return;
          }
          setError("Receiver disconnected before transfer completed.");
          updateStatus("error");
          cleanupConnections(true);
        }
      });

      socket.on("session-expired", () => {
        setError("Session expired! Please create a new secure link.");
        updateStatus("expired");
        cleanupConnections(false);
      });

      socket.on("connect_error", () => {
        if (!socket.active && (statusRef.current === "waiting" || statusRef.current === "creating")) {
          setError("Could not reach signaling server. Please retry.");
          updateStatus("error");
        }
      });

      socket.io.on("reconnect_failed", () => {
        if (statusRef.current === "waiting" || statusRef.current === "creating") {
          setError("Could not reach signaling server. It may be waking up — please retry.");
          updateStatus("error");
        }
      });

      socket.emit("join-session", { code: sessionCode, role: "sender" });
    } catch (err) {
      const msg =
        err.response?.data?.error ||
        err.message ||
        "Failed to create session!";
      setError(msg);
      updateStatus("error");
    }
  }

  const selectFile = (selectedFile) => {
    if (!selectedFile) return;
    if (selectedFile.size > MAX_FILE_SIZE_BYTES) {
      setError("File exceeds the 1 GB maximum transfer limit.");
      return;
    }
    setFile(selectedFile);
    setError("");
    setProgress(0);
    setSafetyCode("");
    setTransferStats({ speed: "", eta: "" });
  };

  const handleFileSelect = (e) => {
    selectFile(e.target.files?.[0]);
  };

  const handleDragOver = (e) => {
    e.preventDefault();
    if (status === "idle") setIsDragging(true);
  };

  const handleDragLeave = () => {
    setIsDragging(false);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragging(false);
    if (status !== "idle") return;
    selectFile(e.dataTransfer.files?.[0]);
  };

  const handleCopy = async (text, type) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedType(type);
      setTimeout(() => setCopiedType(""), 2000);
    } catch {
      // Fallback ignored if clipboard blocked
    }
  };

  const handleCancel = () => {
    cleanupConnections(true);
    updateStatus("idle");
    setFile(null);
    setCode(null);
    sessionCodeRef.current = null;
    setProgress(0);
    setError("");
    setTimeRemaining(null);
    setSafetyCode("");
    setConnectionMode("");
    setTransferStats({ speed: "", eta: "" });
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const handleRetrySameFile = () => {
    cleanupConnections(true);
    updateStatus("idle");
    setCode(null);
    sessionCodeRef.current = null;
    setProgress(0);
    setError("");
    setTimeRemaining(null);
    setSafetyCode("");
    setConnectionMode("");
    setTransferStats({ speed: "", eta: "" });
  };

  const shareUrl = code
    ? `${window.location.origin}/?code=${code}`
    : "";

  return (
    <div className="app-shell">
      <nav className="app-nav">
        <div className="app-logo">
          <div className="app-logo-circle">C</div>
          <span className="app-logo-text">CipherDrop</span>
        </div>
        <button
          onClick={() => {
            cleanupConnections(true);
            onBack();
          }}
          className="app-back-button"
        >
          ← Back
        </button>
      </nav>

      <main className="sender-page-main">
        <div className="sender-page-inner">
          <h1 className="sender-heading">Send Files Securely</h1>
          <p className="sender-subtitle">
            Direct peer-to-peer transfer with end-to-end AES-256-GCM encryption.
          </p>

          <div
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            className={
              "sender-upload-box " +
              (isDragging ? "sender-upload-box-hover " : "") +
              (status !== "idle" ? "sender-upload-box-disabled" : "")
            }
          >
            <input
              ref={fileInputRef}
              type="file"
              onChange={handleFileSelect}
              disabled={status !== "idle"}
              className="sender-upload-input"
              aria-label="Choose a file to send"
            />

            <div className="sender-upload-content">
              <div className="sender-upload-icon-circle">↑</div>
              <h2 className="sender-upload-title">Drag &amp; drop your file</h2>
              <p className="sender-upload-text">
                or click to browse from your device
              </p>
              <p className="sender-upload-meta">
                Up to 1 GB per transfer • Encrypted in your browser
              </p>
            </div>
          </div>

          {error && <div className="sender-error-modern">{error}</div>}

          {file && (
            <div className="sender-file-section">
              <h3 className="sender-file-title">Selected File</h3>
              <div className="sender-file-card">
                <div className="sender-file-icon">
                  {(file.name.split(".").pop() || "FILE")
                    .toUpperCase()
                    .slice(0, 4)}
                </div>
                <div className="sender-file-info">
                  <p className="sender-file-name">{file.name}</p>
                  <p className="sender-file-size">{formatBytes(file.size)}</p>
                </div>
              </div>

              {status === "idle" && (
                <button onClick={startSession} className="sender-primary-btn">
                  Create Secure Code
                </button>
              )}
            </div>
          )}

          {code && status !== "idle" && status !== "completed" && (
            <div className="sender-code-box-modern">
              <p className="sender-code-label-modern">
                Share this code or link with the receiver:
              </p>
              <p className="sender-code-modern">{code}</p>

              <div className="sender-copy-row">
                <button
                  type="button"
                  onClick={() => handleCopy(code, "code")}
                  className="sender-copy-btn"
                >
                  {copiedType === "code" ? "✓ Code Copied" : "Copy Code"}
                </button>
                <button
                  type="button"
                  onClick={() => handleCopy(shareUrl, "link")}
                  className="sender-copy-btn"
                >
                  {copiedType === "link" ? "✓ Link Copied" : "Copy Invite Link"}
                </button>
              </div>
            </div>
          )}

          {safetyCode && (
            <div className="safety-code-badge">
              <span>Key Verification:</span>{" "}
              <strong>{safetyCode}</strong>
              {connectionMode && (
                <span> • {connectionMode}</span>
              )}
            </div>
          )}

          {code &&
            (status === "waiting" || status === "connected") &&
            timeRemaining !== null && (
              <div className="sender-timer">
                <p className="sender-timer-text">
                  Code expires in:{" "}
                  <span className="sender-timer-value">
                    {Math.floor(timeRemaining / 60)}:
                    {String(timeRemaining % 60).padStart(2, "0")}
                  </span>
                </p>
              </div>
            )}

          {status === "creating" && (
            <div className="sender-status-pill">
              Waking server &amp; creating session...
            </div>
          )}

          {status === "waiting" && (
            <div className="sender-status-pill">
              Waiting for receiver to enter the code...
            </div>
          )}

          {status === "connected" && (
            <div className="sender-status-pill">
              Receiver joined — establishing encrypted peer connection...
            </div>
          )}

          {status === "transferring" && (
            <div className="sender-progress-modern">
              <div className="sender-progress-track">
                <div
                  className="sender-progress-fill-modern"
                  style={{ width: `${progress}%` }}
                />
              </div>
              <p className="sender-progress-text">
                {progress}% Complete
                {transferStats.speed ? ` • ${transferStats.speed}` : ""}
                {transferStats.eta ? ` • ~${transferStats.eta} left` : ""}
              </p>
            </div>
          )}

          {status === "completed" && (
            <div className="sender-success-modern">
              ✅ File sent and verified by receiver!
            </div>
          )}

          {(status === "error" || status === "expired") && file && (
            <button
              onClick={handleRetrySameFile}
              className="sender-primary-btn sender-retry-btn"
            >
              Try Again With Same File
            </button>
          )}

          {status !== "idle" && (
            <button onClick={handleCancel} className="sender-secondary-btn">
              {status === "completed" ? "Send Another File" : "Cancel"}
            </button>
          )}
        </div>
      </main>
    </div>
  );
}
