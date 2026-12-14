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
  CONNECTION_ATTEMPTS,
  DIRECT_CONNECTION_ERROR,
  METERED_RELAY_ATTEMPT,
  getMeteredIceServers,
  createPeerConnection,
  detectConnectionMode,
} from "../utils/webrtc";
import { formatBytes, formatSpeed, formatDuration } from "../utils/format";
import { transferSample } from "../utils/transferProgress";
import Brand from "./Brand";
import { transferDigest } from "../utils/integrity";
import { sealControl, openControl, passwordProof } from "../utils/offer";
import { playCompletion, downloadZip } from "./TransferExtras";
import { BATCH_TYPE, unpackTransfer, validateManifest } from "../utils/batch";
import { createReceiveStore } from "../utils/receiveStore";

export default function Receiver({ onBack, initialCode = "" }) {
  const [code, setCode] = useState(initialCode);
  const [offer, setOffer] = useState(null);
  const [password, setPassword] = useState("");
  const [approvalBusy, setApprovalBusy] = useState(false);
  const offerPartsRef = useRef([]);
  const [status, setStatus] = useState("idle");
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [receivedFileName, setReceivedFileName] = useState("");
  const [receivedFileSize, setReceivedFileSize] = useState(0);
  const [downloads, setDownloads] = useState([]);
  const downloadUrlsRef = useRef([]);
  const earlyFileRef = useRef({manifest:null,index:0,busy:false});
  const [zipBusy, setZipBusy] = useState(false);
  const [safetyCode, setSafetyCode] = useState("");
  const [connectionMode, setConnectionMode] = useState("");
  const [speedText, setSpeedText] = useState("");
  const [etaText, setEtaText] = useState("");
  const sampleRef = useRef({time:0,bytes:0,speed:0});

  const statusRef = useRef("idle");
  const socketRef = useRef(null);
  const pcRef = useRef(null);
  const dataChannelRef = useRef(null);
  const aesKeyRef = useRef(null);
  const workerPoolRef = useRef(null);
  const remoteDescSetRef = useRef(false);
  const cancelledRef = useRef(false);
  const sessionCodeRef = useRef("");

  const receiveStoreRef = useRef(null);
  const retainedStoreRef = useRef(null);
  const generationRef = useRef(0);
  const finalizingRef = useRef(false);
  const lastAckBytesRef = useRef(0);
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
  const currentAttemptRef = useRef(0);
  const connectedOnceRef = useRef(false);
  const approvedRef = useRef(false);
  const recoveryTimerRef = useRef(null);

  const updateStatus = useCallback((nextStatus) => {
    statusRef.current = nextStatus;
    setStatus(nextStatus);
  }, []);

  const cleanupConnections = useCallback((emitCleanup = false) => {
    cancelledRef.current = true;
    approvedRef.current=false;
    clearTimeout(recoveryTimerRef.current);
    generationRef.current++;
    finalizingRef.current = false;
    offerPartsRef.current = [];
    earlyFileRef.current = {manifest:null,index:0,busy:false};
    lastAckBytesRef.current = 0;
    lastUiUpdateRef.current = 0;
    sampleRef.current = {time:0,bytes:0,speed:0};
    setEtaText("");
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
    aesKeyRef.current = null;
    remoteDescSetRef.current = false;
    const store = receiveStoreRef.current;
    receiveStoreRef.current = null;
    if (store) store.dispose().catch(() => {});
    receivedBytesRef.current = 0;
    chunkQueueRef.current = [];
    iceQueueRef.current = [];
    nextSeqRef.current = 0;
    nextFlushSeqRef.current = 0;
    reorderMapRef.current.clear();
    inFlightDecryptsRef.current.clear();
    currentAttemptRef.current = 0;
    connectedOnceRef.current = false;
  }, []);

  useEffect(() => {
    return () => {
      cleanupConnections(false);
      retainedStoreRef.current?.dispose().catch(() => {});
      retainedStoreRef.current = null;
    };
  }, [cleanupConnections]);

  const clearDownloadUrls = useCallback(() => {
    downloadUrlsRef.current.forEach(url => URL.revokeObjectURL(url));
    downloadUrlsRef.current = [];
  }, []);
  useEffect(() => () => clearDownloadUrls(), [clearDownloadUrls]);

  const publishCompletedFiles = useCallback(async () => {
    const state=earlyFileRef.current,store=receiveStoreRef.current,generation=generationRef.current;
    if(!store || state.busy || cancelledRef.current || fileMetaRef.current?.type!==BATCH_TYPE) return;
    state.busy=true;
    try {
      if(!state.manifest){
        if(receivedBytesRef.current<4)return;
        const prefix=await store.snapshot(0,4,"");
        const length=new DataView(await prefix.arrayBuffer()).getUint32(0);
        if(!length||length>256*1024||length+4>fileMetaRef.current.size)throw new Error("Invalid batch manifest.");
        if(receivedBytesRef.current<length+4)return;
        const header=await store.snapshot(4,4+length,"");
        const entries=JSON.parse(await header.text());
        state.manifest=validateManifest(entries,length+4,fileMetaRef.current.size);
      }
      while(state.index<state.manifest.length){
        const entry=state.manifest[state.index];
        if(receivedBytesRef.current<entry.end || finalizingRef.current)return;
        if(entry.end-entry.start>32*1024*1024){state.index++;continue;}
        const blob=await store.snapshot(entry.start,entry.end,entry.type);
        if(cancelledRef.current||generation!==generationRef.current||finalizingRef.current)return;
        const url=URL.createObjectURL(blob); downloadUrlsRef.current.push(url);
        const item={name:entry.name,size:blob.size,url};state.index++;
        setDownloads(previous=>[...previous,item]);
      }
    } finally {state.busy=false;}
  }, []);

  const updateProgressUi = useCallback((bytesReceived, totalBytes) => {
    const now = Date.now();
    const previous = sampleRef.current;
    if (bytesReceived <= previous.bytes && bytesReceived !== totalBytes) return;
    const elapsed = Math.max(.001, (now - (previous.time || transferStartRef.current || now))/1000);
    const instantaneous = (bytesReceived-previous.bytes)/elapsed;
    const speed = previous.speed ? previous.speed*.65+instantaneous*.35 : instantaneous;
    sampleRef.current = {time:now,bytes:bytesReceived,speed};
    const sample = transferSample(bytesReceived,totalBytes,speed);
    setProgress(sample.percent);
    setSpeedText(sample.verifying ? "" : formatSpeed(sample.speed));
    setEtaText(sample.verifying ? "Verifying integrity…" : sample.speed>0 ? "~"+formatDuration(sample.eta)+" left" : "");
    const channel = dataChannelRef.current;
    if (channel?.readyState === "open") channel.send(JSON.stringify({type:"received-bytes",bytes:sample.bytes,speed:sample.speed}));
  }, []);

  const flushOrderedChunks = useCallback(() => {
    const map = reorderMapRef.current;
    while (map.has(nextFlushSeqRef.current)) {
      const decrypted = map.get(nextFlushSeqRef.current);
      map.delete(nextFlushSeqRef.current);
      nextFlushSeqRef.current++;

      if (!receiveStoreRef.current) throw new Error("Receive storage is not ready.");
      receiveStoreRef.current.append(decrypted);
      receivedBytesRef.current += decrypted.byteLength;
    }

    if (!transferStartRef.current && receivedBytesRef.current > 0) {
      transferStartRef.current = Date.now();
    }

  }, []);

  const processEncryptedPayload = useCallback(
    async (seq, payload) => {
      if (cancelledRef.current) return;

      const generation = generationRef.current;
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

      if (cancelledRef.current || generation !== generationRef.current) return;
      reorderMapRef.current.set(seq, decrypted);
      flushOrderedChunks();
      const drainedBytes = receivedBytesRef.current;
      await receiveStoreRef.current?.drain();
      if (!cancelledRef.current && generation === generationRef.current && drainedBytes > lastAckBytesRef.current) {
        const now=Date.now();
        const total=fileMetaRef.current?.size || 0;
        if (now-lastUiUpdateRef.current >= 100 || drainedBytes===total || drainedBytes-lastAckBytesRef.current>=1024*1024) {
          lastUiUpdateRef.current=now;
          lastAckBytesRef.current=drainedBytes;
          updateProgressUi(drainedBytes,total);
          await publishCompletedFiles();
        }
      }
    },
    [flushOrderedChunks, updateProgressUi, publishCompletedFiles]
  );

  const finalizeDownload = useCallback(async (done) => {
    const channel = dataChannelRef.current;
    const meta = fileMetaRef.current || {};
    if (receivedBytesRef.current !== meta.size) {
      setError("The file arrived incomplete. Ask the sender to retry.");
      updateStatus("error");
      cleanupConnections(false);
      return;
    }
    const store = receiveStoreRef.current;
    try {
      if (!store) throw new Error("Receive storage is unavailable.");
      const blob = await store.finish(meta.type || "application/octet-stream");
      if (done.digestVersion !== 1 || !/^[a-f0-9]{64}$/.test(done.digest || "") || await transferDigest(blob) !== done.digest) {
        throw new Error("Transfer integrity verification failed. Ask the sender to update CipherDrop and retry.");
      }
      const files = await unpackTransfer(blob, meta);
      if (cancelledRef.current || dataChannelRef.current !== channel) return;
      retainedStoreRef.current = store;
      receiveStoreRef.current = null;
      const completed = files.map(file => { const url=URL.createObjectURL(file.blob);downloadUrlsRef.current.push(url);return {name:file.name,size:file.blob.size,url}; });
      setDownloads(completed);
    } catch (err) {
      if (cancelledRef.current || dataChannelRef.current !== channel) return;
      setError("Could not read the received files: " + err.message);
      updateStatus("error");
      cleanupConnections(false);
      return;
    }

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
    setEtaText("");
    updateStatus("completed");
    playCompletion();
    finalizeTimerRef.current = setTimeout(() => {
      cleanupConnections(true);
    }, 1500);
  }, [cleanupConnections, updateStatus]);

  const dispatchDecryptTask = useCallback(
    (seq, payload) => {
      const generation = generationRef.current;
      const task = processEncryptedPayload(seq, payload)
        .catch((err) => {
          console.error("Receive error:", err);
          if (!cancelledRef.current && generation === generationRef.current && statusRef.current !== "completed") {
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
      if (typeof rawData === "string" && ["approval","receiving"].includes(statusRef.current)) {
        let control; try { control = JSON.parse(rawData); } catch {}
        if (control?.type === "wrong-password") { approvedRef.current=false; updateStatus("approval"); setError("Incorrect transfer password."); return; }
        if (control?.type === "offer-part" && statusRef.current === "approval") {
          const {index,total,frame} = control;
          if (!Number.isInteger(total) || total < 1 || total > 4 || !Number.isInteger(index) || index < 0 || index >= total) return;
          offerPartsRef.current[index] = frame;
          const parts = offerPartsRef.current;
          if (Array.from({length:total},(_,i)=>parts[i]).every(Boolean)) {
            const generation = generationRef.current;
            openControl(aesKeyRef.current, parts.slice(0,total)).then(value=>{
              if (cancelledRef.current || generation !== generationRef.current) return;
              if (!Array.isArray(value.files) || !value.files.length || value.files.length > 100 || typeof value.salt !== "string" || value.files.some(f=>typeof f.name!=="string" || !Number.isSafeInteger(f.size) || f.size<0)) throw new Error("Invalid file preview.");
              setOffer(value);
            }).catch(err=>{if(generation===generationRef.current){setError(err.message);updateStatus("error");cleanupConnections(false);}});
          }
          return;
        }
      }
      if (statusRef.current !== "receiving") return;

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
        const generation = generationRef.current;
        const task = rawData
          .arrayBuffer()
          .then((buf) => {
            if (cancelledRef.current || generation !== generationRef.current) return;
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
          if (finalizingRef.current) return;
          finalizingRef.current = true;
          const generation = generationRef.current;
          Promise.all(Array.from(inFlightDecryptsRef.current)).then(() => {
            if (!cancelledRef.current && generation === generationRef.current && statusRef.current !== "error") {
              finalizeDownload(msg);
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
      processEncryptedPayload,
      updateStatus,
    ]
  );

  async function setupPeerConnection(sessionCode, offerSdp, attempt, keysReady) {
    const tier=((attempt-1)%METERED_RELAY_ATTEMPT)+1;
    const config = CONNECTION_ATTEMPTS[tier - 1];
    if (
      !Number.isInteger(attempt) || attempt <= currentAttemptRef.current ||
      attempt > METERED_RELAY_ATTEMPT*4+1 || (connectedOnceRef.current && !approvedRef.current)
    ) return;

    const socket = socketRef.current;
    currentAttemptRef.current = attempt;
    remoteDescSetRef.current = false;
    iceQueueRef.current = [];

    try {
      await keysReady;
      const iceServers = config?.iceServers ?? await getMeteredIceServers(socket, sessionCode);
      if (socketRef.current !== socket || currentAttemptRef.current !== attempt) return;
      if (!aesKeyRef.current) throw new Error("Could not establish encryption keys.");
      if (!config && !iceServers.length) throw new Error(DIRECT_CONNECTION_ERROR);

      if(approvedRef.current){
        updateStatus("reconnecting");
        // Wait for already accepted frames to finish, then discard any gap after the contiguous prefix.
        await Promise.allSettled(Array.from(inFlightDecryptsRef.current));
        if(socketRef.current!==socket || currentAttemptRef.current!==attempt || cancelledRef.current)return;
        generationRef.current++;
        reorderMapRef.current.clear();chunkQueueRef.current=[];
        nextSeqRef.current=0;nextFlushSeqRef.current=0;finalizingRef.current=false;
        await receiveStoreRef.current?.drain();
      }
      dataChannelRef.current?.close();
      dataChannelRef.current = null;
      pcRef.current?.close();

      if (attempt > 1) setConnectionMode(config ? "Trying STUN" : "Trying Metered relay");
      const pc = createPeerConnection(
        event=>{if(attempt===currentAttemptRef.current && event.target===dataChannelRef.current)onMessage(event);},
        ({ type, candidate, state, channel }) => {
          if (attempt !== currentAttemptRef.current || socketRef.current !== socket) return;
          if (type === "ice") {
            socket.emit("signal", {
              code: sessionCode,
              payload: { type: "ice", candidate, attempt },
            });
          } else if (type === "channelOpen") {
            connectedOnceRef.current = true;
            dataChannelRef.current = channel;
            if(approvedRef.current){
              clearTimeout(recoveryTimerRef.current);
              const offset=receivedBytesRef.current;
              lastAckBytesRef.current=offset;
              sampleRef.current={time:Date.now(),bytes:offset,speed:0};
              setSpeedText("");setEtaText("");setError("");
              sealControl(aesKeyRef.current,{offset}).then(frames=>{
                if(channel!==dataChannelRef.current||cancelledRef.current)return;
                updateStatus("receiving");channel.send(JSON.stringify({type:"resume",frames}));
              }).catch(err=>{if(channel===dataChannelRef.current&&!cancelledRef.current){setError(err.message);updateStatus("error");cleanupConnections(false);}});
              return;
            }
            channel.send(JSON.stringify({ type: "received-bytes", bytes: 0 }));
            transferStartRef.current = Date.now();
            detectConnectionMode(pc).then((label) => {
              if (socketRef.current === socket) setConnectionMode(label || "Connected");
            });
            setOffer(null); setPassword(""); updateStatus("approval");
          } else if (["receiving", "approval"].includes(statusRef.current) && (
            type === "channelClosed" || type === "channelError" ||
            (type === "state" && state === "failed")
          )) {
            if(approvedRef.current && socketRef.current?.connected && !finalizingRef.current){
              updateStatus("reconnecting");setSpeedText("");setEtaText("");
              clearTimeout(recoveryTimerRef.current);
              recoveryTimerRef.current=setTimeout(()=>{if(statusRef.current==="reconnecting"){setError("Could not resume transfer.");updateStatus("error");cleanupConnections(false);}},120000);
              return;
            }
            setError("The direct connection was lost during transfer.");
            updateStatus("error");
            cleanupConnections(false);
          }
        },
        iceServers
      );
      pcRef.current = pc;
      await pc.setRemoteDescription(new RTCSessionDescription(offerSdp));
      if (pc !== pcRef.current || attempt !== currentAttemptRef.current) return;
      remoteDescSetRef.current = true;

      while (pc === pcRef.current && attempt === currentAttemptRef.current && iceQueueRef.current.length > 0) {
        const candidate = iceQueueRef.current.shift();
        await pc.addIceCandidate(candidate).catch(console.error);
      }

      if (pc !== pcRef.current || attempt !== currentAttemptRef.current) return;
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      if (pc !== pcRef.current || attempt !== currentAttemptRef.current) return;

      socket.emit("signal", {
        code: sessionCode,
        payload: { type: "answer", sdp: pc.localDescription, attempt },
      });
    } catch (err) {
      if (socketRef.current !== socket || currentAttemptRef.current !== attempt) return;
      setError(err.message || "Failed to establish WebRTC connection");
      updateStatus("error");
      cleanupConnections(false);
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
      retainedStoreRef.current?.dispose().catch(() => {});
      retainedStoreRef.current = null;
      clearDownloadUrls();
      setDownloads([]);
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
        setReceivedFileName(meta.type === BATCH_TYPE ? "File batch" : meta.fileName || "unknown");
        setReceivedFileSize(meta.size || 0);
      }

      updateStatus("waiting");

      const socket = io(API_URL, {
        transports: ["websocket", "polling"],
        tryAllTransports: true,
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
          setError("The sender did not respond. Bring their browser to the foreground and try again.");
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

      let localKeys;
      let keysReady;
      socket.on("session-ready", async (fileMeta) => {
        if (sessionReady) return;
        sessionReady = true;
        clearTimeout(readyTimeoutId);

        fileMetaRef.current = fileMeta;
        setReceivedFileName(fileMeta?.type === BATCH_TYPE ? "File batch" : fileMeta?.fileName || "unknown");
        setReceivedFileSize(fileMeta?.size || 0);

        try {
          localKeys = Promise.all([generateECDHKeyPair(), createReceiveStore(fileMeta?.size || 0)]).then(async ([keys, store]) => {
            if (socketRef.current !== socket) { await store.dispose(); throw new Error("Session closed."); }
            receiveStoreRef.current = store;
            return keys;
          });
          const { publicJwk } = await localKeys;
          if (socketRef.current === socket) {
            socket.emit("public-key", { code: cleanCode, publicKey: publicJwk });
          }
        } catch (err) {
          if (socketRef.current !== socket) return;
          setError("Web Crypto key generation failed: " + err.message);
          updateStatus("error");
          cleanupConnections(false);
        }
      });

      socket.on("public-key", (remotePublicKey) => {
        if (!localKeys || keysReady) return;
        keysReady = localKeys.then(async ({ keyPair, publicJwk }) => {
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

          while (chunkQueueRef.current.length > 0) {
            const { seq, payload } = chunkQueueRef.current.shift();
            dispatchDecryptTask(seq, payload);
          }
        }).catch((err) => {
          if (socketRef.current !== socket) return;
          setError("Key derivation failed: " + err.message);
          updateStatus("error");
          cleanupConnections(false);
        });
      });

      socket.on("signal", async (data) => {
        if (!data) return;

        if (data.type === "connection-failed") {
          setError(DIRECT_CONNECTION_ERROR);
          updateStatus("error");
          cleanupConnections(false);
        } else if (data.type === "offer" && keysReady) {
          await setupPeerConnection(cleanCode, data.sdp, data.attempt || 1, keysReady);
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
    retainedStoreRef.current?.dispose().catch(() => {});
    retainedStoreRef.current = null;
    clearDownloadUrls();
    setDownloads([]);
    setError("");
    setReceivedFileName("");
    setReceivedFileSize(0);
    setSafetyCode("");
    setConnectionMode("");
    setSpeedText("");
  };

  const respondToOffer = async (accept) => {
    const channel = dataChannelRef.current;
    if (statusRef.current !== "approval" || channel?.readyState !== "open") return;
    if (accept) {
      if (!offer || approvalBusy || (offer.salt && !password)) return;
      setApprovalBusy(true);
      try {
        const proof = offer.salt ? await passwordProof(password, offer.salt) : "";
        const frames = await sealControl(aesKeyRef.current, {proof});
        if (cancelledRef.current || channel !== dataChannelRef.current) return;
        setError(""); approvedRef.current=true; transferStartRef.current = Date.now(); updateStatus("receiving"); channel.send(JSON.stringify({type:"accept",frames}));
      } catch(err) { setError(err.message); } finally { setApprovalBusy(false); }
    }
    else { channel.send(JSON.stringify({ type: "decline" })); updateStatus("declined"); setTimeout(() => { if (statusRef.current === "declined") cleanupConnections(false); }, 250); }
  };
  const saveAll = async () => {
    setZipBusy(true);
    try { await downloadZip(downloads); } catch (err) { setError("Could not create ZIP: " + err.message); } finally { setZipBusy(false); }
  };
  const canEnterCode = status === "idle" || status === "error";

  return (
    <div className="app-shell">
      <nav className="app-nav">
        <Brand />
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
          <h1 className="receiver-heading">Receive files</h1>
          {error && <div className="receiver-error-modern" role="alert">{error}</div>}

          {canEnterCode && (
            <form onSubmit={(event) => {
              event.preventDefault();
              if (code.length === 6) join();
            }}>
              <div className="receiver-code-section">
                <label className="receiver-code-label" htmlFor="session-code-input">
                  Transfer code
                </label>
                <div className={"receiver-code-field" + (code.length === 6 ? " is-complete" : "")}>
                  <div className="receiver-code-digits" aria-hidden="true">
                    {Array.from({ length: 6 }, (_, index) => (
                      <span className={"receiver-digit-slot" + (code[index] ? " is-filled" : "") + (index === code.length ? " is-next" : "")} key={index}>
                        {code[index] ? <span className="receiver-digit-pop" key={code[index]}>{code[index]}</span> : <span className="receiver-digit-placeholder">–</span>}
                      </span>
                    ))}
                  </div>
                  <input
                    id="session-code-input"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={code}
                    onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
                    className="receiver-code-input receiver-code-native"
                  />
                </div>
              </div>
              <button type="submit" disabled={code.length !== 6} className="receiver-primary-btn">
                Receive file
              </button>
            </form>
          )}

          {status === "checking" && (
            <div className="sender-status-pill" role="status">Checking transfer code…</div>
          )}
          {(status === "waiting" || status === "connected") && (
            <div className="sender-status-pill" role="status">Connecting to the sender…</div>
          )}

          {safetyCode && (
            <div className="safety-code-badge">
              <span>Safety code</span>
              <strong>{safetyCode}</strong>
              {connectionMode && <span>· {connectionMode}</span>}
            </div>
          )}

          {status === "approval" && <div className="receiver-approval"><h2>Incoming transfer</h2><p>{receivedFileName} · {formatBytes(receivedFileSize)}</p>{offer ? <ul className="offer-files">{offer.files.map((f,i)=><li key={i}>{f.name}<small>{formatBytes(f.size)}</small></li>)}</ul> : <p>Loading encrypted file details…</p>}{offer?.salt && <label className="offer-password-label">Transfer password<input type="password" autoComplete="off" maxLength={128} value={password} onChange={e=>setPassword(e.target.value)} /></label>}<p className="approval-note">Verify the safety code with the sender before accepting.</p><div className="approval-actions"><button className="sender-copy-btn" onClick={() => respondToOffer(false)}>Decline</button><button className="sender-primary-btn" disabled={!offer || approvalBusy || Boolean(offer?.salt && !password)} onClick={() => respondToOffer(true)}>Accept files</button></div></div>}
          {status === "declined" && <div className="sender-status-pill">Transfer declined.</div>}
          {status === "reconnecting" && <div className="receiver-progress-section" role="status">Reconnecting · {progress}% preserved…</div>}
          {status === "receiving" && (
            <div className="receiver-progress-section">
              <div className="receiver-file-summary">
                <p className="receiver-file-name">{receivedFileName}</p>
                <p className="receiver-file-size">{formatBytes(receivedFileSize)}</p>
              </div>
              <div className="receiver-progress-track-modern liquid-track" role="progressbar" aria-label="File received" aria-valuenow={progress}>
                <div className="receiver-progress-fill-modern" style={{ width: `${progress}%` }} />
              </div>
              <p className="receiver-progress-text-modern">
                {progress}% received{speedText ? ` · ${speedText}` : ""}{etaText ? ` · ${etaText}` : ""}
              </p>
            </div>
          )}

          {status === "completed" && (
            <div className="receiver-success-modern" role="status">
              {downloads.length === 1 ? downloads[0].name + " is ready." : downloads.length + " files are ready."}
            </div>
          )}
          {(status === "completed" || (status === "receiving" && downloads.length > 0)) && (
            <div className="transfer-queue receiver-downloads">
              {status === "receiving" && <p className="receiver-progress-text-modern">Completed files are ready to save. Full batch verification is pending.</p>}
              {status === "completed" && downloads.length > 1 && <button className="receiver-primary-btn" disabled={zipBusy} onClick={saveAll}>{zipBusy ? "Preparing ZIP…" : "Download all as ZIP"}</button>}
              {downloads.map(item => (
                <a key={item.url} className="sender-file-card transfer-download" href={item.url} download={item.name} aria-label={"Download " + item.name}>
                  <div className="sender-file-icon" aria-hidden="true">↓</div>
                  <div className="sender-file-info">
                    <p className="sender-file-name">{item.name}</p>
                    <p className="sender-file-size">{formatBytes(item.size)}</p>
                  </div>
                  <span className="transfer-file-state">Download</span>
                </a>
              ))}
            </div>
          )}

          {!canEnterCode && (
            <button onClick={handleCancel} className="receiver-secondary-btn-modern">
              {status === "completed" ? "Receive more files" : "Cancel"}
            </button>
          )}
        </div>
      </main>
    </div>
  );
}
