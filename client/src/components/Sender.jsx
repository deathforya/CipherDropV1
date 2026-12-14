import React, { useState, useRef, useEffect, useCallback } from "react";
import io from "socket.io-client";
import { API_URL, createSession } from "../api/api";
import {
  ENCRYPTED_FRAME_OVERHEAD,
  generateECDHKeyPair,
  deriveAESKey,
  deriveSafetyCode,
} from "../utils/crypto";
import { createCryptoWorkerPool } from "../utils/cryptoWorkerPool";
import {
  CONNECTION_ATTEMPTS,
  DIRECT_CONNECTION_ERROR,
  METERED_RELAY_ATTEMPT,
  METERED_RELAY_TIMEOUT_MS,
  getMeteredIceServers,
  createPeerConnection,
  sendWithBackpressure,
  detectConnectionMode,
} from "../utils/webrtc";
import { formatBytes, formatSpeed, formatDuration } from "../utils/format";
import { transferSample } from "../utils/transferProgress";
import Brand from "./Brand";
import InviteQR from "./InviteQR";
import { transferDigest } from "../utils/integrity";
import { sealControl, openControl, passwordProof } from "../utils/offer";
import { FilePreview, playCompletion } from "./TransferExtras";
import TransferMotion from "./TransferMotion";
import { createTransferPayload, fileKey, fileProgress, MAX_BATCH_FILES, MAX_TRANSFER_BYTES } from "../utils/batch";

const DEFAULT_SESSION_DURATION = 3 * 60; // 3 minutes in seconds
const MAX_DATA_CHANNEL_FRAME = 64 * 1024;

export default function Sender({ onBack, onSessionCreated, sessionCreatedAt }) {
  const [files, setFiles] = useState([]);
  const [password, setPassword] = useState("");
  const [sentBytes, setSentBytes] = useState(0);
  const [headerBytes, setHeaderBytes] = useState(0);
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

  const receiverBytesRef = useRef(null);
  const statusRef = useRef("idle");
  const socketRef = useRef(null);
  const pcRef = useRef(null);
  const dataChannelRef = useRef(null);
  const aesKeyRef = useRef(null);
  const workerPoolRef = useRef(null);
  const iceQueueRef = useRef([]);
  const remoteDescSetRef = useRef(false);
  const webrtcStartedRef = useRef(false);
  const cancelledRef = useRef(false);
  const sessionCodeRef = useRef(null);
  const fileInputRef = useRef(null);
  const sessionDurationRef = useRef(DEFAULT_SESSION_DURATION);
  const ackTimeoutRef = useRef(null);
  const fallbackTimerRef = useRef(null);
  const attemptRef = useRef(0);
  const connectedOnceRef = useRef(false);
  const recoveryCountRef = useRef(0);
  const approvedRef = useRef(false);
  const recoveryTimerRef = useRef(null);

  const updateStatus = useCallback((nextStatus) => {
    statusRef.current = nextStatus;
    setStatus(nextStatus);
  }, []);

  const cleanupConnections = useCallback((emitCleanup = true) => {
    cancelledRef.current = true;
    clearTimeout(recoveryTimerRef.current);
    recoveryCountRef.current=0;
    approvedRef.current=false;
    receiverBytesRef.current = null;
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
    iceQueueRef.current = [];
    remoteDescSetRef.current = false;
    webrtcStartedRef.current = false;
    attemptRef.current = 0;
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

      if (remaining === 0 && !["transferring","reconnecting"].includes(statusRef.current)) {
        setError("Session expired! Please create a new secure link.");
        updateStatus("expired");
        cleanupConnections(true);
      }
    };

    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [code, status, sessionCreatedAt, cleanupConnections, updateStatus]);

  async function sendFile(channel, targetFile, maxMessageSize, offsetBytes=0) {
    const active=()=>!cancelledRef.current && dataChannelRef.current===channel && channel.readyState==="open";
    const totalBytes = targetFile.size;
    const frameSize = maxMessageSize > 0
      ? Math.min(MAX_DATA_CHANNEL_FRAME, maxMessageSize)
      : 16 * 1024;
    const chunkSize = frameSize - ENCRYPTED_FRAME_OVERHEAD;
    if (chunkSize < 1) throw new Error("This browser's data channel cannot send encrypted chunks.");
    const totalChunks = Math.ceil((totalBytes-offsetBytes) / chunkSize);
    const pool =
      workerPoolRef.current || (await createCryptoWorkerPool(aesKeyRef.current));
    workerPoolRef.current = pool;

    const windowSize = Math.max(2, pool.size * 2);
    let sentBytes = offsetBytes;

    const encryptSliceAt = async (chunkIdx) => {
      const offset = offsetBytes + chunkIdx * chunkSize;
      const slice = targetFile.slice(offset, Math.min(offset + chunkSize, totalBytes));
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
        if (!active()) return;

        const { size, frame } = await inFlight.get(sendIdx);
        inFlight.delete(sendIdx);

        if (nextReadIdx < totalChunks && active()) {
          inFlight.set(nextReadIdx, encryptSliceAt(nextReadIdx));
          nextReadIdx++;
        }

        if (!active()) return;
        const waitStart = Date.now();
        while (receiverBytesRef.current !== null && sentBytes - receiverBytesRef.current >= 4 * 1024 * 1024) {
          if (!active()) return;
          if (channel.readyState !== "open" || Date.now() - waitStart > 30000) throw new Error("Receiver storage is not keeping up.");
          await new Promise(resolve => setTimeout(resolve, 15));
        }
        await sendWithBackpressure(channel, frame);

        sentBytes += size;

      }
    } finally {
      // Prevent unhandled promise rejections if loop exits early on error/cancel
      for (const pendingPromise of inFlight.values()) {
        pendingPromise.catch(() => {});
      }
      inFlight.clear();
    }

    if (!active()) return;
    const digest = await transferDigest(targetFile);
    if (cancelledRef.current || channel !== dataChannelRef.current) return;

    await sendWithBackpressure(
      channel,
      JSON.stringify({
        type: "done",
        digest,
        digestVersion: 1,
        totalBytes,
        totalChunks,
      })
    );
    // Progress is updated exclusively by receiver confirmations.

    ackTimeoutRef.current = setTimeout(() => {
      if (statusRef.current === "transferring") {
        setError("The receiver did not confirm the full file. Keep both transfer pages open and try again.");
        updateStatus("error");
        cleanupConnections(true);
      }
    }, 120000);
  }

  function failConnection(sessionCode) {
    socketRef.current?.emit("signal", {
      code: sessionCode,
      payload: { type: "connection-failed" },
    });
    setError(DIRECT_CONNECTION_ERROR);
    updateStatus("error");
    cleanupConnections(true);
  }

  function recoverTransfer(sessionCode,targetFile,channel) {
    if(cancelledRef.current || channel!==dataChannelRef.current || !approvedRef.current || statusRef.current!=="transferring")return false;
    if(!socketRef.current?.connected || recoveryCountRef.current>=3)return false;
    recoveryCountRef.current++;
    updateStatus("reconnecting");
    setTransferStats({speed:"",eta:""});
    clearTimeout(ackTimeoutRef.current);clearTimeout(fallbackTimerRef.current);
    connectedOnceRef.current=false;
    // Monotonic attempt IDs distinguish obsolete ICE and channel events.
    dataChannelRef.current=null;
    channel.close();
    recoveryTimerRef.current=setTimeout(()=>startWebRtcAttempt(sessionCode,targetFile),500);
    return true;
  }

  async function startWebRtcAttempt(sessionCode, targetFile) {
    if (cancelledRef.current || connectedOnceRef.current) return;

    clearTimeout(fallbackTimerRef.current);
    fallbackTimerRef.current = null;
    const attempt = ++attemptRef.current;
    const tier = ((attempt-1)%METERED_RELAY_ATTEMPT)+1;
    if (attempt > METERED_RELAY_ATTEMPT*(recoveryCountRef.current+1)+1) {
      failConnection(sessionCode);
      return;
    }

    const socket = socketRef.current;
    const config = CONNECTION_ATTEMPTS[tier - 1];
    setConnectionMode(config ? "Connecting directly" : "Trying Metered relay");
    try {
      const iceServers = config?.iceServers ?? await getMeteredIceServers(socket, sessionCode);
      if (attempt !== attemptRef.current || socketRef.current !== socket) return;
      if (!config && !iceServers.length) {
        failConnection(sessionCode);
        return;
      }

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

      const pc = createPeerConnection(
        () => {},
        ({ type, candidate, state }) => {
          if (attempt !== attemptRef.current || cancelledRef.current) return;
          if (type === "ice") {
            if (offerSent) sendCandidate(candidate);
            else pendingLocalCandidates.push(candidate);
          } else if (type === "state") {
            if (state === "failed" && !connectedOnceRef.current) {
              startWebRtcAttempt(sessionCode, targetFile);
            } else if (
              state === "failed" &&
              connectedOnceRef.current &&
              statusRef.current !== "completed"
            ) {
              if(recoverTransfer(sessionCode,targetFile,dataChannelRef.current))return;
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

      let offerProof = null;
      let approvalBusy = false;
      let approvalFailures = 0;
      channel.onopen = async () => {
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
          if (socketRef.current === socket) {
            setConnectionMode(label || "Connected");
          }
        });

        if(approvedRef.current){
          updateStatus("reconnecting");
          ackTimeoutRef.current=setTimeout(()=>{if(statusRef.current==="reconnecting"){setError("Resume handshake timed out.");updateStatus("error");cleanupConnections(true);}},15000);
          return;
        }
        updateStatus("approval");
        try {
          const salt = password ? crypto.randomUUID() : "";
          offerProof = password ? await passwordProof(password, salt) : null;
          const frames = await sealControl(aesKeyRef.current, { salt, files: files.map(f => ({name:f.name,size:f.size,type:f.type})) });
          if (cancelledRef.current || channel !== dataChannelRef.current) return;
          for (let index=0; index<frames.length; index++) await sendWithBackpressure(channel, JSON.stringify({type:"offer-part",index,total:frames.length,frame:frames[index]}));
        } catch (err) { setError(err.message); updateStatus("error"); cleanupConnections(true); return; }
        ackTimeoutRef.current = setTimeout(() => {
          if (statusRef.current === "approval") { setError("Receiver approval timed out."); updateStatus("error"); cleanupConnections(true); }
        }, 120000);
      };

      const beginApprovedTransfer = (offset=0) => {
        if (!["approval","reconnecting"].includes(statusRef.current) || cancelledRef.current) return;
        approvedRef.current=true;
        receiverBytesRef.current=offset;
        clearTimeout(ackTimeoutRef.current);
        ackTimeoutRef.current = null;
        updateStatus("transferring");
        sendFile(channel, targetFile, pc.sctp?.maxMessageSize,offset).catch((err) => {
          if (!cancelledRef.current && channel===dataChannelRef.current && statusRef.current !== "completed") {
            if(recoverTransfer(sessionCode,targetFile,channel))return;
            setError(err.message || "Transfer failed");
            updateStatus("error");
            cleanupConnections(true);
          }
        });
      };

      channel.onmessage = async (event) => {
        if (typeof event.data !== "string") return;
        try {
          const msg = JSON.parse(event.data);
          if(msg.type==="resume" && approvedRef.current && statusRef.current==="reconnecting") {
            const control=await openControl(aesKeyRef.current,msg.frames);
            if(channel!==dataChannelRef.current || cancelledRef.current || statusRef.current!=="reconnecting")return;
            if(!Number.isSafeInteger(control.offset)||control.offset<0||control.offset>targetFile.size)throw new Error("Invalid resume offset.");
            const sample=transferSample(control.offset,targetFile.size,0);setSentBytes(sample.bytes);setProgress(sample.percent);
            beginApprovedTransfer(control.offset);return;
          }
          if (msg.type === "accept") {
            if (statusRef.current !== "approval" || approvalBusy) return;
            approvalBusy = true;
            try {
              const response = await openControl(aesKeyRef.current, msg.frames);
              if (cancelledRef.current || channel !== dataChannelRef.current) return;
              if (offerProof && response.proof !== offerProof) {
                if (++approvalFailures >= 5) { setError("Too many incorrect passwords."); updateStatus("error"); cleanupConnections(true); }
                else channel.send(JSON.stringify({type:"wrong-password"}));
                return;
              }
              beginApprovedTransfer();
            } finally { approvalBusy = false; }
            return;
          }
          if (msg.type === "decline" && statusRef.current === "approval") { setError("Receiver declined the transfer."); updateStatus("error"); cleanupConnections(true); return; }
          if (msg.type === "received-bytes" && Number.isSafeInteger(msg.bytes) && msg.bytes >= 0 && msg.bytes <= targetFile.size) {
            if (msg.bytes < (receiverBytesRef.current ?? 0)) return;
            receiverBytesRef.current = msg.bytes;
            if (statusRef.current === "transferring") {
              const sample = transferSample(msg.bytes, targetFile.size, msg.speed);
              setSentBytes(sample.bytes);
              setProgress(sample.percent);
              setTransferStats({ speed: sample.verifying ? "" : formatSpeed(sample.speed), eta: sample.verifying ? "Verifying" : sample.speed > 0 ? formatDuration(sample.eta) : "" });
            }
          }
          if (msg.type === "ack" && statusRef.current === "transferring") {
            playCompletion();
            setSentBytes(targetFile.size);
            setTransferStats({speed:"",eta:""});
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
          if(recoverTransfer(sessionCode,targetFile,channel))return;
          setError("DataChannel error during transfer.");
          updateStatus("error");
          cleanupConnections(true);
        }
      };

      channel.onclose = () => {
        if (attempt !== attemptRef.current) return;
        if (["transferring", "approval"].includes(statusRef.current) && !cancelledRef.current) {
          if(recoverTransfer(sessionCode,targetFile,channel))return;
          setError("The connection closed before the receiver confirmed the file.");
          updateStatus("error");
          cleanupConnections(true);
        }
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      if (attempt !== attemptRef.current || socketRef.current !== socket) return;

      socket?.emit("signal", {
        code: sessionCode,
        payload: {
          type: "offer",
          sdp: pc.localDescription,
          attempt,
        },
      });
      offerSent = true;
      pendingLocalCandidates.forEach(sendCandidate);
      fallbackTimerRef.current = setTimeout(() => {
        if (attempt === attemptRef.current && socketRef.current === socket) {
          startWebRtcAttempt(sessionCode, targetFile);
        }
      }, config?.timeoutMs ?? METERED_RELAY_TIMEOUT_MS);
    } catch (err) {
      if (attempt !== attemptRef.current || socketRef.current !== socket) return;
      setError(err.message || "Failed to initialize peer connection");
      updateStatus("error");
      cleanupConnections(true);
    }
  }

  async function setupWebRTC(sessionCode, targetFile) {
    if (webrtcStartedRef.current) return;
    webrtcStartedRef.current = true;
    await startWebRtcAttempt(sessionCode, targetFile);
  }

  async function startSession() {
    if (!files.length) {
      setError("Select at least one file first!");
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

      const { payload, headerBytes: batchHeaderBytes } = createTransferPayload(files);
      setSentBytes(0);
      setHeaderBytes(batchHeaderBytes);
      const response = await createSession({
        fileName: payload.name,
        size: payload.size,
        type: payload.type,
      });

      const { code: sessionCode, expiresInMs, senderToken } = response.data;
      if (expiresInMs) {
        sessionDurationRef.current = Math.floor(expiresInMs / 1000);
      }

      sessionCodeRef.current = sessionCode;
      setCode(sessionCode);
      onSessionCreated?.(Date.now());
      updateStatus("waiting");

      const socket = io(API_URL, {
        transports: ["websocket", "polling"],
        tryAllTransports: true,
        reconnection: true,
        reconnectionAttempts: 5,
        timeout: 25000,
      });
      socketRef.current = socket;
      let localKeys;
      let keyExchangeStarted = false;

      socket.on("session-not-found", () => {
        setError("Session could not be joined. Refresh both devices and try again.");
        updateStatus("error");
        cleanupConnections(false);
      });
      socket.on("session-full", () => {
        setError("This transfer session is already occupied.");
        updateStatus("error");
        cleanupConnections(false);
      });
      socket.on("session-ready", async () => {
        if (localKeys) return;
        try {
          localKeys = generateECDHKeyPair();
          const { publicJwk } = await localKeys;
          if (socketRef.current === socket) {
            socket.emit("public-key", { code: sessionCode, publicKey: publicJwk });
          }
        } catch (err) {
          if (socketRef.current !== socket) return;
          setError("Web Crypto key generation failed: " + err.message);
          updateStatus("error");
          cleanupConnections(true);
        }
      });

      socket.on("public-key", async (remotePublicKey) => {
        if (!localKeys || keyExchangeStarted) return;
        keyExchangeStarted = true;
        try {
          const { keyPair, publicJwk } = await localKeys;
          const aesKey = await deriveAESKey(keyPair.privateKey, remotePublicKey);
          const derivedCode = await deriveSafetyCode(publicJwk, remotePublicKey);
          if (socketRef.current !== socket) return;
          const pool = await createCryptoWorkerPool(aesKey);
          if (socketRef.current !== socket) {
            pool.terminate();
            return;
          }
          aesKeyRef.current = aesKey;
          workerPoolRef.current = pool;
          setSafetyCode(derivedCode);
          updateStatus("connected");
          await setupWebRTC(sessionCode, payload);
        } catch (err) {
          if (socketRef.current !== socket) return;
          setError("Key exchange failed: " + err.message);
          updateStatus("error");
          cleanupConnections(true);
        }
      });

      socket.on("signal", async (data) => {
        if (!data) return;
        if (data.attempt && data.attempt !== attemptRef.current) return;

        if (data.type === "answer") {
          const pc = pcRef.current;
          if (!pc) return;
          try {
            await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
            if (pc !== pcRef.current) return;
            remoteDescSetRef.current = true;

            while (pc === pcRef.current && iceQueueRef.current.length > 0) {
              const candidate = iceQueueRef.current.shift();
              await pc.addIceCandidate(candidate).catch(console.error);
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

      socket.emit("join-session", { code: sessionCode, role: "sender", ...(senderToken ? { senderToken } : {}) });
    } catch (err) {
      const msg =
        err.response?.data?.error ||
        err.message ||
        "Failed to create session!";
      setError(msg);
      updateStatus("error");
    }
  }

  const selectFiles = (selectedFiles) => {
    if (status !== "idle" || !selectedFiles?.length) return;
    const next = [...files];
    const keys = new Set(next.map(fileKey));
    for (const selected of Array.from(selectedFiles)) {
      const key = fileKey(selected);
      if (!keys.has(key)) {
        next.push(selected);
        keys.add(key);
      }
    }
    if (next.length > MAX_BATCH_FILES || next.reduce((sum, item) => sum + item.size, 0) > MAX_TRANSFER_BYTES) {
      setError("Choose up to 100 files and 1 GB total.");
      return;
    }
    setFiles(next);
    setError("");
    setProgress(0);
    setSentBytes(0);
    setHeaderBytes(0);
    setSafetyCode("");
    setTransferStats({ speed: "", eta: "" });
  };

  const handleFileSelect = (e) => {
    selectFiles(e.target.files);
    e.target.value = "";
  };

  const removeFile = (key) => {
    if (status !== "idle") return;
    setFiles(previous => previous.filter(item => fileKey(item) !== key));
    setError("");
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
    selectFiles(e.dataTransfer.files);
  };

  const shareInvite = async (url) => {
    try { if (navigator.share) await navigator.share({ title: "CipherDrop", text: "Receive my files", url }); else await navigator.clipboard.writeText(url); } catch (err) { if (err.name !== "AbortError") setError("Could not share the invite link."); }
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
    setFiles([]);
    setSentBytes(0);
    setHeaderBytes(0);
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
    setSentBytes(0);
    setHeaderBytes(0);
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

  const perFileProgress = fileProgress(files, sentBytes, headerBytes, status === "completed");
  const activeIndex = perFileProgress.findIndex(value => value < 100);
  const shareUrl = code
    ? `${window.location.origin}/?code=${code}`
    : "";

  return (
    <div className="app-shell">
      <nav className="app-nav">
        <Brand />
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
          <h1 className="sender-heading">Send files</h1>
          {status === "idle" && <p className="sender-subtitle">Choose files, then share one transfer code.</p>}
          {status === "idle" && (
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
                ref={fileInputRef}
                type="file"
                multiple
                onChange={handleFileSelect}
                className="sender-upload-input"
                aria-label="Choose a file or multiple files to send"
              />

              <div className="sender-upload-content">
                <TransferMotion mode="select" files={files} />
                <h2 className="sender-upload-title">Drop files or browse</h2>
                <p className="sender-upload-meta">Up to 100 files · 1 GB total</p>
              </div>
            </div>
          )}

          {error && <div className="sender-error-modern" role="alert">{error}</div>}

          {files.length > 0 && (
            <div className="sender-file-section">
              <p className="transfer-queue-heading">{files.length} {files.length === 1 ? "file" : "files"} · {formatBytes(files.reduce((sum, item) => sum + item.size, 0))}</p>
              <div className="transfer-queue">
                {files.map((file, index) => {
                  const pct = perFileProgress[index];
                  const active = status === "transferring" && index === activeIndex;
                  const finished = status === "completed" || pct >= 100;
                  return (
                    <div className={"sender-file-card transfer-file-card" + (active ? " is-transferring" : "")} key={fileKey(file)}>
                      <div className="transfer-card-fill" style={{ "--water-level": pct + "%" }} aria-hidden="true" />
                      <FilePreview file={file} />
                      <div className="sender-file-info">
                        <p className="sender-file-name">{file.name}</p>
                        <p className="sender-file-size">{formatBytes(file.size)}{active && transferStats.speed ? " · " + transferStats.speed : ""}</p>
                      </div>
                      {status === "idle" ? (
                        <button type="button" className="transfer-remove" onClick={() => removeFile(fileKey(file))} aria-label={"Remove " + file.name}>×</button>
                      ) : (
                        <span className="transfer-file-state" role="progressbar" aria-label={file.name + " progress"} aria-valuenow={Math.floor(pct)}>
                          {finished ? (status === "completed" ? "✓ Sent" : "Sent") : active ? Math.floor(pct) + "%" : pct > 0 ? Math.floor(pct) + "%" : "Queued"}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>

              {status === "idle" && (
                <><label className="offer-password-label">Optional transfer password<input type="password" autoComplete="new-password" maxLength={128} value={password} onChange={e=>setPassword(e.target.value)} placeholder="Leave blank for no password" /></label><button onClick={startSession} className="sender-primary-btn">
                  Create transfer code
                </button></>
              )}
            </div>
          )}

          {code && (status === "waiting" || status === "connected") && (
            <div className="sender-code-box-modern">
              <div className="sender-code-pair">
                <div className="sender-code-number">
                  <p className="sender-code-label-modern">Transfer code</p>
                  <p className="sender-code-modern">{code}</p>
                </div>
                <InviteQR url={shareUrl} />
              </div>

              <div className="sender-copy-row">
                <button
                  type="button"
                  onClick={() => handleCopy(code, "code")}
                  className="sender-copy-btn"
                >
                  {copiedType === "code" ? "Code copied" : "Copy code"}
                </button>
                <button
                  type="button"
                  onClick={() => handleCopy(shareUrl, "link")}
                  className="sender-copy-btn"
                >
                  {copiedType === "link" ? "Link copied" : "Copy invite link"}
                </button>
                {typeof navigator.share === "function" && <button type="button" className="sender-copy-btn" onClick={() => shareInvite(shareUrl)}>Share invite</button>}
              </div>
            </div>
          )}

          {safetyCode && (
            <div className="safety-code-badge">
              <span>Safety code</span>
              <strong>{safetyCode}</strong>
              {connectionMode && (
                <span>· {connectionMode}</span>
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
            <div className="sender-status-pill" role="status">
              Creating transfer code…
            </div>
          )}

          {status === "waiting" && (
            <div className="sender-status-pill" role="status">
              Waiting for the receiver…
            </div>
          )}

          {status === "connected" && (
            <div className="sender-status-pill" role="status">
              Connecting to the receiver…
            </div>
          )}

          {status === "reconnecting" && <div className="sender-status-pill" role="status">Reconnecting · {progress}% preserved…</div>}
          {status === "approval" && <div className="sender-status-pill" role="status">Waiting for receiver to accept…</div>}
          {status === "transferring" && (
            <div className="sender-progress-modern">
              <TransferMotion mode="sending" files={files} activeIndex={activeIndex} progress={progress} />
              <div className="sender-progress-track liquid-track" role="progressbar" aria-label="Total transfer progress" aria-valuenow={progress}>
                <div
                  className="sender-progress-fill-modern"
                  style={{ width: `${progress}%` }}
                />
              </div>
              <p className="sender-progress-text">
                {progress === 100 ? "Confirming delivery…" : progress + "% Complete"}
                {transferStats.speed ? ` • ${transferStats.speed}` : ""}
                {transferStats.eta === "Verifying" ? " • Verifying integrity…" : transferStats.eta ? ` • ~${transferStats.eta} left` : ""}
              </p>
            </div>
          )}

          {status === "completed" && (
            <div className="sender-success-modern" role="status">
              <TransferMotion mode="success" files={files} />
              {files.length === 1 ? "File sent and verified." : "All files sent and verified."}
            </div>
          )}

          {(status === "error" || status === "expired") && files.length > 0 && (
            <button
              onClick={handleRetrySameFile}
              className="sender-primary-btn"
            >
              Try again
            </button>
          )}

          {status !== "idle" && (
            <button onClick={handleCancel} className="sender-secondary-btn">
              {status === "completed" ? "Send more files" : "Cancel"}
            </button>
          )}
        </div>
      </main>
    </div>
  );
}
