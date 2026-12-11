import React, { useState, useRef, useEffect, useCallback } from "react";
import io from "socket.io-client";
import { API_URL, checkSession } from "../api/api";
import {
  generateECDHKeyPair,
  deriveAESKey,
  deriveSafetyCode,
  decryptBinaryChunk,
  decryptChunk,
} from "../utils/crypto";
import { createCryptoWorkerPool } from "../utils/cryptoWorkerPool";
import {
  resolveIceConfig,
  resolveRelayIceConfig,
  createPeerConnection,
  detectConnectionMode,
} from "../utils/webrtc";
import { formatBytes, formatSpeed } from "../utils/format";

export default function Receiver({ onBack, initialCode = "" }) {
  const [code, setCode] = useState(initialCode);
  const [status, setStatus] = useState("idle");
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [receivedFileName, setReceivedFileName] = useState("");
  const [receivedFileSize, setReceivedFileSize] = useState(0);
  const [safetyCode, setSafetyCode] = useState("");
  const [connectionMode, setConnectionMode] = useState("");
  const [speedText, setSpeedText] = useState("");

  const statusRef = useRef("idle");
  const socketRef = useRef(null);
  const pcRef = useRef(null);
  const dataChannelRef = useRef(null);
  const keyPairRef = useRef(null);
  const localPubJwkRef = useRef(null);
  const aesKeyRef = useRef(null);
  const workerPoolRef = useRef(null);
  const remoteDescSetRef = useRef(false);
  const cancelledRef = useRef(false);
  const sessionCodeRef = useRef("");

  const receivedChunksRef = useRef([]);
  const receivedBytesRef = useRef(0);
  const chunkQueueRef = useRef([]);
  const iceQueueRef = useRef([]);
  const fileMetaRef = useRef(null);
  const nextSeqRef = useRef(0);
  const nextFlushSeqRef = useRef(0);
  const reorderMapRef = useRef(new Map());
  const inFlightDecryptsRef = useRef(new Set());
  const transferStartRef = useRef(0);
  const lastUiUpdateRef = useRef(0);
  const finalizeTimerRef = useRef(null);
  const iceConfigRef = useRef(null);
  const currentAttemptRef = useRef(0);
  const currentModeRef = useRef("direct");
  const connectedOnceRef = useRef(false);

  const updateStatus = useCallback((nextStatus) => {
    statusRef.current = nextStatus;
    setStatus(nextStatus);
  }, []);

  const cleanupConnections = useCallback((emitCleanup = false) => {
    cancelledRef.current = true;
    if (finalizeTimerRef.current) {
      clearTimeout(finalizeTimerRef.current);
      finalizeTimerRef.current = null;
    }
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
    if (socketRef.current) {
      if (emitCleanup && sessionCodeRef.current) {
        try {
          socketRef.current.emit("cleanup-session", {
            code: sessionCodeRef.current,
          });
        } catch {
          // Ignore
        }
      }
      socketRef.current.disconnect();
      socketRef.current = null;
    }
    if (workerPoolRef.current) {
      workerPoolRef.current.terminate();
      workerPoolRef.current = null;
    }
    keyPairRef.current = null;
    localPubJwkRef.current = null;
    aesKeyRef.current = null;
    remoteDescSetRef.current = false;
    receivedChunksRef.current = [];
    receivedBytesRef.current = 0;
    chunkQueueRef.current = [];
    iceQueueRef.current = [];
    nextSeqRef.current = 0;
    nextFlushSeqRef.current = 0;
    reorderMapRef.current.clear();
    inFlightDecryptsRef.current.clear();
    iceConfigRef.current = null;
    currentAttemptRef.current = 0;
    currentModeRef.current = "direct";
    connectedOnceRef.current = false;
  }, []);

  useEffect(() => {
    return () => {
      cleanupConnections(false);
    };
  }, [cleanupConnections]);

  const updateProgressUi = useCallback((bytesReceived, totalBytes) => {
    const now = Date.now();
    if (now - lastUiUpdateRef.current < 150 && bytesReceived < totalBytes) {
      return;
    }
    lastUiUpdateRef.current = now;

    const pct =
      totalBytes > 0
        ? Math.min(100, Math.round((bytesReceived / totalBytes) * 100))
        : 100;
    setProgress(pct);

    const elapsedSec = (now - transferStartRef.current) / 1000;
    if (elapsedSec > 0.2) {
      setSpeedText(formatSpeed(bytesReceived / elapsedSec));
    }
  }, []);

  const flushOrderedChunks = useCallback(() => {
    const map = reorderMapRef.current;
    while (map.has(nextFlushSeqRef.current)) {
      const decrypted = map.get(nextFlushSeqRef.current);
      map.delete(nextFlushSeqRef.current);
      nextFlushSeqRef.current++;

      receivedChunksRef.current.push(decrypted);
      receivedBytesRef.current += decrypted.byteLength;
    }

    if (!transferStartRef.current && receivedBytesRef.current > 0) {
      transferStartRef.current = Date.now();
    }

    const expectedSize = fileMetaRef.current?.size || 0;
    updateProgressUi(receivedBytesRef.current, expectedSize);
  }, [updateProgressUi]);

  const processEncryptedPayload = useCallback(
    async (seq, payload) => {
      if (cancelledRef.current) return;

      const pool = workerPoolRef.current;
      let decrypted;
      if (payload instanceof ArrayBuffer) {
        decrypted = pool
          ? await pool.decrypt(payload)
          : await decryptBinaryChunk(aesKeyRef.current, payload);
      } else {
        decrypted = await decryptChunk(
          aesKeyRef.current,
          payload.iv,
          payload.cipher
        );
      }

      if (cancelledRef.current) return;
      reorderMapRef.current.set(seq, decrypted);
      flushOrderedChunks();
    },
    [flushOrderedChunks]
  );

  const finalizeDownload = useCallback(() => {
    const meta = fileMetaRef.current || {};
    const blob = new Blob(receivedChunksRef.current, {
      type: meta.type || "application/octet-stream",
    });

    // Free chunk references immediately to keep browser RAM low
    receivedChunksRef.current = [];

    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = meta.fileName || "downloaded-file";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);

    setTimeout(() => URL.revokeObjectURL(url), 10_000);

    // Send ACK so sender knows file arrived intact before closing channel/socket
    try {
      if (dataChannelRef.current?.readyState === "open") {
        dataChannelRef.current.send(JSON.stringify({ type: "ack" }));
      }
    } catch {
      // Ignore if channel already closed
    }

    setProgress(100);
    setSpeedText("");
    updateStatus("completed");
    finalizeTimerRef.current = setTimeout(() => {
      cleanupConnections(true);
    }, 300);
  }, [cleanupConnections, updateStatus]);

  const dispatchDecryptTask = useCallback(
    (seq, payload) => {
      const task = processEncryptedPayload(seq, payload)
        .catch((err) => {
          console.error("Receive error:", err);
          if (!cancelledRef.current && statusRef.current !== "completed") {
            setError(`Transfer error: ${err.message}`);
            updateStatus("error");
            cleanupConnections(false);
          }
        })
        .finally(() => {
          inFlightDecryptsRef.current.delete(task);
        });

      inFlightDecryptsRef.current.add(task);
      return task;
    },
    [cleanupConnections, processEncryptedPayload, updateStatus]
  );

  // Dispatch chunks in parallel to worker pool while preserving sequence order
  const onMessage = useCallback(
    (event) => {
      if (cancelledRef.current) return;
      const rawData = event.data;

      if (rawData instanceof ArrayBuffer) {
        const seq = nextSeqRef.current++;
        if (!aesKeyRef.current) {
          chunkQueueRef.current.push({ seq, payload: rawData });
          return;
        }
        dispatchDecryptTask(seq, rawData);
        return;
      }

      if (ArrayBuffer.isView(rawData)) {
        const seq = nextSeqRef.current++;
        const buf = rawData.buffer.slice(
          rawData.byteOffset,
          rawData.byteOffset + rawData.byteLength
        );
        if (!aesKeyRef.current) {
          chunkQueueRef.current.push({ seq, payload: buf });
          return;
        }
        dispatchDecryptTask(seq, buf);
        return;
      }

      if (rawData instanceof Blob) {
        const seq = nextSeqRef.current++;
        const task = rawData
          .arrayBuffer()
          .then((buf) => {
            if (!aesKeyRef.current) {
              chunkQueueRef.current.push({ seq, payload: buf });
              return;
            }
            return processEncryptedPayload(seq, buf);
          })
          .catch((err) => {
            console.error("Receive error:", err);
            if (!cancelledRef.current && statusRef.current !== "completed") {
              setError(`Transfer error: ${err.message}`);
              updateStatus("error");
              cleanupConnections(false);
            }
          })
          .finally(() => {
            inFlightDecryptsRef.current.delete(task);
          });
        inFlightDecryptsRef.current.add(task);
        return;
      }

      if (typeof rawData === "string") {
        let msg;
        try {
          msg = JSON.parse(rawData);
        } catch {
          return;
        }

        if (msg.type === "done" || msg.done) {
          Promise.all(Array.from(inFlightDecryptsRef.current)).then(() => {
            if (!cancelledRef.current && statusRef.current !== "error") {
              flushOrderedChunks();
              finalizeDownload();
            }
          });
          return;
        }

        const seq = nextSeqRef.current++;
        if (!aesKeyRef.current) {
          chunkQueueRef.current.push({ seq, payload: msg });
          return;
        }
        dispatchDecryptTask(seq, msg);
      }
    },
    [
      cleanupConnections,
      dispatchDecryptTask,
      finalizeDownload,
      flushOrderedChunks,
      processEncryptedPayload,
      updateStatus,
    ]
  );

  async function setupPeerConnection(
    sessionCode,
    offerSdp,
    { mode = "direct", restart = false, attempt = 1 } = {}
  ) {
    if (attempt <= currentAttemptRef.current) return;
    currentAttemptRef.current = attempt;
    remoteDescSetRef.current = false;
    iceQueueRef.current = [];
    try {
      if (!iceConfigRef.current) {
        iceConfigRef.current = await resolveIceConfig();
      }
      const iceConfig = mode === "relay"
        ? await resolveRelayIceConfig(socketRef.current, sessionCode, iceConfigRef.current)
        : iceConfigRef.current;
      if (cancelledRef.current || currentAttemptRef.current !== attempt) return;

      const { stunOnlyServers, allIceServers } = iceConfig;
      const canReusePc =
        pcRef.current &&
        restart &&
        mode === "direct" &&
        currentModeRef.current === "direct";

      let pc = pcRef.current;
      if (!canReusePc) {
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

        currentModeRef.current = mode;
        const iceServers = mode === "relay" ? allIceServers : stunOnlyServers;
        pc = createPeerConnection(
          onMessage,
          ({ type, candidate, state, channel }) => {
            if (attempt !== currentAttemptRef.current || cancelledRef.current) return;
            if (type === "ice" && socketRef.current) {
              socketRef.current.emit("signal", {
                code: sessionCode,
                payload: { type: "ice", candidate, attempt },
              });
            } else if (type === "channelOpen") {
              connectedOnceRef.current = true;
              dataChannelRef.current = channel;
              transferStartRef.current = Date.now();
              detectConnectionMode(pc).then((label) => {
                if (label && !cancelledRef.current) {
                  setConnectionMode(label);
                }
              });
              updateStatus("receiving");
            } else if (type === "state") {
              // Only report failure if we were already connected or on final relay mode
              if (
                state === "failed" &&
                statusRef.current !== "completed" &&
                (connectedOnceRef.current || mode === "relay")
              ) {
                setError(
                  "Peer-to-peer connection failed. Strict NAT/firewall detected."
                );
                updateStatus("error");
                cleanupConnections(false);
              }
            }
          },
          iceServers
        );
        pcRef.current = pc;
      }

      await pc.setRemoteDescription(new RTCSessionDescription(offerSdp));
      if (cancelledRef.current || currentAttemptRef.current !== attempt) return;
      remoteDescSetRef.current = true;

      while (iceQueueRef.current.length > 0) {
        const candidate = iceQueueRef.current.shift();
        await pc.addIceCandidate(candidate).catch(console.error);
      }

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      if (cancelledRef.current || currentAttemptRef.current !== attempt) return;

      socketRef.current?.emit("signal", {
        code: sessionCode,
        payload: { type: "answer", sdp: pc.localDescription, attempt },
      });

      if (!connectedOnceRef.current) {
        updateStatus("connected");
      }
    } catch (err) {
      if (cancelledRef.current || currentAttemptRef.current !== attempt) return;
      setError(err.message || "Failed to establish WebRTC connection");
      updateStatus("error");
    }
  }

  async function join() {
    const cleanCode = code.trim();
    if (!cleanCode) {
      setError("Please enter a 6-digit session code.");
      return;
    }

    cleanupConnections(false);
    cancelledRef.current = false;
    sessionCodeRef.current = cleanCode;

    try {
      updateStatus("checking");
      setError("");
      setProgress(0);
      setSafetyCode("");
      setConnectionMode("");
      setSpeedText("");
      transferStartRef.current = 0;

      const response = await checkSession(cleanCode);
      if (!response.data.ok) {
        const reason = response.data.reason;
        setError(
          reason === "session_full"
            ? "This session already has an active receiver."
            : "Invalid or expired code!"
        );
        updateStatus("error");
        return;
      }

      const meta = response.data.fileMeta;
      if (meta) {
        fileMetaRef.current = meta;
        setReceivedFileName(meta.fileName || "unknown");
        setReceivedFileSize(meta.size || 0);
      }

      updateStatus("waiting");

      const socket = io(API_URL, {
        transports: ["websocket", "polling"],
        reconnection: true,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 5000,
        reconnectionAttempts: 5,
        timeout: 25000,
      });
      socketRef.current = socket;

      let sessionReady = false;
      const readyTimeoutId = setTimeout(() => {
        if (!sessionReady && statusRef.current === "waiting") {
          setError("Could not connect to sender. Please check the code and retry.");
          updateStatus("error");
          cleanupConnections(false);
        }
      }, 20000);

      socket.on("session-expired", () => {
        sessionReady = true;
        clearTimeout(readyTimeoutId);
        setError("Session expired!");
        updateStatus("error");
        cleanupConnections(false);
      });

      socket.on("session-not-found", () => {
        sessionReady = true;
        clearTimeout(readyTimeoutId);
        setError("Invalid or expired code!");
        updateStatus("error");
        cleanupConnections(false);
      });

      socket.on("session-full", () => {
        sessionReady = true;
        clearTimeout(readyTimeoutId);
        setError("This session already has an active receiver.");
        updateStatus("error");
        cleanupConnections(false);
      });

      socket.on("session-ready", async (fileMeta) => {
        if (sessionReady) return;
        sessionReady = true;
        clearTimeout(readyTimeoutId);

        fileMetaRef.current = fileMeta;
        setReceivedFileName(fileMeta?.fileName || "unknown");
        setReceivedFileSize(fileMeta?.size || 0);

        try {
          const { keyPair, publicJwk } = await generateECDHKeyPair();
          keyPairRef.current = keyPair;
          localPubJwkRef.current = publicJwk;
          socket.emit("public-key", { code: cleanCode, publicKey: publicJwk });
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

          while (chunkQueueRef.current.length > 0) {
            const { seq, payload } = chunkQueueRef.current.shift();
            dispatchDecryptTask(seq, payload);
          }
        } catch (err) {
          setError("Key derivation failed: " + err.message);
          updateStatus("error");
        }
      });

      socket.on("signal", async (data) => {
        if (!data) return;

        if (data.type === "offer") {
          // Wait briefly for AES key if offer raced slightly ahead of public-key
          const start = Date.now();
          while (!aesKeyRef.current && !cancelledRef.current) {
            if (Date.now() - start > 15000) {
              setError("Timed out waiting for encryption key.");
              updateStatus("error");
              return;
            }
            await new Promise((r) => setTimeout(r, 25));
          }
          if (!cancelledRef.current) {
            await setupPeerConnection(cleanCode, data.sdp, {
              mode: data.mode || "direct",
              restart: Boolean(data.restart),
              attempt: data.attempt || 1,
            });
          }
        } else if (data.type === "ice") {
          if (data.attempt && data.attempt !== currentAttemptRef.current) {
            return;
          }
          if (!remoteDescSetRef.current || !pcRef.current) {
            iceQueueRef.current.push(data.candidate);
          } else {
            pcRef.current.addIceCandidate(data.candidate).catch(console.error);
          }
        }
      });

      socket.on("peer-disconnected", () => {
        if (statusRef.current !== "completed" && statusRef.current !== "idle") {
          setError("Sender disconnected before transfer completed.");
          updateStatus("error");
          cleanupConnections(false);
        }
      });

      socket.on("connect_error", () => {
        if (!socket.active && statusRef.current !== "completed") {
          clearTimeout(readyTimeoutId);
          setError("Unable to reach server. It may be waking up — please try again.");
          updateStatus("error");
        }
      });

      socket.io.on("reconnect_failed", () => {
        clearTimeout(readyTimeoutId);
        if (statusRef.current !== "completed") {
          setError("Unable to reach server. It may be waking up — please try again.");
          updateStatus("error");
        }
      });

      socket.emit("join-session", { code: cleanCode, role: "receiver" });
    } catch (e) {
      const msg =
        e.response?.data?.error ||
        "Unable to reach server or invalid code.";
      setError(msg);
      updateStatus("error");
    }
  }

  const handleCancel = () => {
    cleanupConnections(false);
    updateStatus("idle");
    setCode("");
    sessionCodeRef.current = "";
    setProgress(0);
    setError("");
    setReceivedFileName("");
    setReceivedFileSize(0);
    setSafetyCode("");
    setConnectionMode("");
    setSpeedText("");
  };

  const handleRetry = () => {
    cleanupConnections(false);
    updateStatus("idle");
    setProgress(0);
    setError("");
    setSafetyCode("");
    setConnectionMode("");
    setSpeedText("");
  };

  const isBusy =
    status !== "idle" && status !== "error";

  return (
    <div className="app-shell">
      <nav className="app-nav">
        <div className="app-logo">
          <div className="app-logo-circle">C</div>
          <span className="app-logo-text">CipherDrop</span>
        </div>
        <button
          onClick={() => {
            cleanupConnections(false);
            onBack();
          }}
          className="app-back-button"
        >
          ← Back
        </button>
      </nav>

      <main className="receiver-page-main">
        <div className="receiver-page-inner">
          <div className="receiver-card">
            <div className="receiver-card-header">
              <div className="receiver-lock-icon-circle">🔒</div>
              <h1 className="receiver-heading">Receive Files</h1>
              <p className="receiver-subtitle">
                Enter the 6-digit code from the sender to start receiving
              </p>
            </div>

            {error && <div className="receiver-error-modern">{error}</div>}

            <div className="receiver-code-section">
              <label className="receiver-code-label" htmlFor="session-code-input">
                Security Code
              </label>
              <input
                id="session-code-input"
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && code.trim().length === 6 && status === "idle") {
                    join();
                  }
                }}
                placeholder="Enter 6-digit code"
                disabled={isBusy}
                className="receiver-code-input"
              />
            </div>

            {status === "idle" && (
              <div className="receiver-info-banner">
                <p>
                  Your file is decrypted directly inside your browser — the server never sees your data.
                </p>
              </div>
            )}

            {status === "idle" && (
              <button
                onClick={join}
                disabled={code.trim().length < 6}
                className={
                  "receiver-primary-btn " +
                  (code.trim().length < 6 ? "receiver-primary-btn-disabled" : "")
                }
              >
                Retrieve File
              </button>
            )}

            {status === "checking" && (
              <div className="sender-status-pill">
                Checking code &amp; waking server...
              </div>
            )}

            {status === "waiting" && (
              <div className="sender-status-pill">
                Connecting to sender...
              </div>
            )}

            {status === "connected" && (
              <div className="sender-status-pill">
                Keys verified — opening encrypted P2P tunnel...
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

            {status === "receiving" && (
              <div className="receiver-progress-section">
                <div className="receiver-file-summary">
                  <p className="receiver-file-name">
                    <strong>File:</strong> {receivedFileName}
                  </p>
                  <p className="receiver-file-size">
                    <strong>Size:</strong> {formatBytes(receivedFileSize)}
                  </p>
                </div>

                <div className="receiver-progress-track-modern">
                  <div
                    className="receiver-progress-fill-modern"
                    style={{ width: `${progress}%` }}
                  />
                </div>
                <p className="receiver-progress-text-modern">
                  {progress}% received{speedText ? ` • ${speedText}` : ""}
                </p>
              </div>
            )}

            {status === "completed" && (
              <div className="receiver-success-modern">
                ✅ {receivedFileName} received and decrypted! Download started.
              </div>
            )}

            {status === "error" && (
              <button onClick={handleRetry} className="receiver-primary-btn">
                Try Again
              </button>
            )}

            {status !== "idle" && (
              <button
                onClick={handleCancel}
                className="receiver-secondary-btn-modern"
              >
                {status === "completed" ? "Receive Another File" : "Cancel"}
              </button>
            )}

            <div className="receiver-status-footer">
              <p>
                <strong>Status:</strong> {status}
              </p>
              {code && (
                <p>
                  <strong>Session Code:</strong> {code}
                </p>
              )}
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
