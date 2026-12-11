import { getIceServers } from "../api/api";

export const DEFAULT_STUN_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" },
  { urls: "stun:stun2.l.google.com:19302" },
];

// Keep backward-compatible export name
export const DEFAULT_ICE_SERVERS = DEFAULT_STUN_SERVERS;

function getEnvTurnServers() {
  const rawUrls = process.env.REACT_APP_TURN_URLS || process.env.REACT_APP_TURN_URL;
  const turnUser = process.env.REACT_APP_TURN_USER;
  const turnPass = process.env.REACT_APP_TURN_PASS;

  if (!rawUrls) return [];

  const urls = rawUrls
    .split(",")
    .map((u) => u.trim())
    .filter(Boolean);

  if (urls.length === 0) return [];

  const entry = { urls: urls.length === 1 ? urls[0] : urls };
  if (turnUser) entry.username = turnUser;
  if (turnPass) entry.credential = turnPass;
  return [entry];
}

function isTurnEntry(entry) {
  const urls = Array.isArray(entry?.urls) ? entry.urls : [entry?.urls];
  return urls.some((u) => typeof u === "string" && /^turns?:/i.test(u.trim()));
}

/**
 * Separates STUN-only servers (for Direct P2P Stage 1) from full STUN+TURN servers
 * (for Stage 2 fallback only if direct P2P cannot punch through).
 */
export function splitIceServers(iceServers = []) {
  const stunOnly = [];
  const turnOnly = [];

  for (const entry of iceServers) {
    if (!entry?.urls) continue;
    const urls = Array.isArray(entry.urls) ? entry.urls : [entry.urls];
    const stunUrls = urls.filter((u) => typeof u === "string" && /^stun:/i.test(u.trim()));
    const turnUrls = urls.filter((u) => typeof u === "string" && /^turns?:/i.test(u.trim()));

    if (stunUrls.length > 0) {
      stunOnly.push({
        urls: stunUrls.length === 1 ? stunUrls[0] : stunUrls,
      });
    }
    if (turnUrls.length > 0 || isTurnEntry(entry)) {
      const turnEntry = {
        urls: turnUrls.length === 1 ? turnUrls[0] : turnUrls.length > 0 ? turnUrls : entry.urls,
      };
      if (entry.username) turnEntry.username = entry.username;
      if (entry.credential) turnEntry.credential = entry.credential;
      turnOnly.push(turnEntry);
    }
  }

  const stunOnlyServers = stunOnly.length > 0 ? stunOnly : DEFAULT_STUN_SERVERS;
  const allIceServers = [...stunOnlyServers, ...turnOnly];

  return {
    stunOnlyServers,
    allIceServers,
    hasTurn: turnOnly.length > 0,
  };
}

/**
 * Resolves ICE servers from backend + client env, returning both STUN-only
 * and full STUN+TURN server lists so connections always attempt direct P2P first.
 */
export async function resolveIceConfig() {
  const envTurn = getEnvTurnServers();

  try {
    const response = await getIceServers();
    const serverIce = Array.isArray(response?.data?.iceServers)
      ? response.data.iceServers
      : [];

    if (serverIce.length > 0) {
      return splitIceServers([...DEFAULT_STUN_SERVERS, ...serverIce, ...envTurn]);
    }
  } catch (err) {
    console.warn("Could not fetch ICE servers from backend, using fallback STUN/TURN:", err.message);
  }

  return splitIceServers([...DEFAULT_STUN_SERVERS, ...envTurn]);
}

export async function resolveIceServers() {
  const { allIceServers } = await resolveIceConfig();
  return allIceServers;
}

export async function resolveRelayIceConfig(socket, code, fallback) {
  if (!socket?.connected) return fallback;
  try {
    const response = await socket.timeout(6500).emitWithAck("relay-ice-servers", code);
    if (Array.isArray(response?.iceServers)) {
      const config = splitIceServers([...fallback.stunOnlyServers, ...response.iceServers]);
      if (config.hasTurn) return config;
    }
  } catch {
    // Continue with the fallback configuration if signaling times out.
  }
  return fallback;
}

export function createPeerConnection(onData, onState, iceServers = DEFAULT_STUN_SERVERS) {
  const pc = new RTCPeerConnection({
    iceServers: iceServers && iceServers.length > 0 ? iceServers : DEFAULT_STUN_SERVERS,
    iceCandidatePoolSize: 6,
    bundlePolicy: "max-bundle",
    rtcpMuxPolicy: "require",
  });

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      onState?.({ type: "ice", candidate: event.candidate });
    }
  };

  pc.ondatachannel = (event) => {
    const channel = event.channel;
    channel.binaryType = "arraybuffer";
    channel.onmessage = onData;
    channel.onopen = () => {
      onState?.({ type: "channelOpen", channel });
    };
    channel.onclose = () => {
      onState?.({ type: "channelClose" });
    };
    channel.onerror = (err) => {
      onState?.({ type: "channelError", error: err });
    };
  };

  pc.onconnectionstatechange = () => {
    onState?.({ type: "state", state: pc.connectionState });
  };

  pc.oniceconnectionstatechange = () => {
    onState?.({ type: "iceState", state: pc.iceConnectionState });
  };

  return pc;
}

/**
 * Inspects RTCPeerConnection stats to determine whether traffic flows
 * directly peer-to-peer (host/srflx/prflx) or through a TURN relay.
 */
export async function detectConnectionMode(pc) {
  if (!pc || typeof pc.getStats !== "function") return "";
  try {
    const stats = await pc.getStats();
    let activePair = null;

    stats.forEach((report) => {
      if (report.type === "transport" && report.selectedCandidatePairId) {
        activePair = stats.get(report.selectedCandidatePairId) || null;
      }
    });

    if (!activePair) {
      stats.forEach((report) => {
        if (
          report.type === "candidate-pair" &&
          (report.nominated || report.state === "succeeded")
        ) {
          activePair = report;
        }
      });
    }

    if (!activePair) return "";
    const local = stats.get(activePair.localCandidateId);
    const remote = stats.get(activePair.remoteCandidateId);
    const types = [local?.candidateType, remote?.candidateType];

    if (types.includes("relay")) {
      return "Relayed via TURN";
    }
    if (types.includes("host")) {
      return "Direct LAN P2P";
    }
    if (types.includes("srflx") || types.includes("prflx")) {
      return "Direct Internet P2P";
    }
  } catch {
    // Ignore stats errors on unsupported browsers
  }
  return "";
}

const HIGH_WATER_MARK = 1024 * 1024; // 1 MB
const LOW_WATER_MARK = 256 * 1024;   // 256 KB
const BACKPRESSURE_TIMEOUT_MS = 30000;

/**
 * Sends a chunk/message over an RTCDataChannel with SCTP backpressure control
 * so memory stays flat and large transfers don't overflow the send queue.
 */
export async function sendWithBackpressure(channel, data) {
  if (channel.readyState !== "open") {
    throw new Error("DataChannel is not open");
  }

  if (channel.bufferedAmount > HIGH_WATER_MARK) {
    channel.bufferedAmountLowThreshold = LOW_WATER_MARK;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error("Transfer stalled: peer stopped acknowledging data"));
      }, BACKPRESSURE_TIMEOUT_MS);

      const cleanup = () => {
        clearTimeout(timer);
        channel.removeEventListener("bufferedamountlow", onLow);
        channel.removeEventListener("close", onClose);
        channel.removeEventListener("error", onError);
      };
      const onLow = () => {
        cleanup();
        resolve();
      };
      const onClose = () => {
        cleanup();
        reject(new Error("Connection closed during transfer"));
      };
      const onError = () => {
        cleanup();
        reject(new Error("DataChannel error during transfer"));
      };

      channel.addEventListener("bufferedamountlow", onLow);
      channel.addEventListener("close", onClose);
      channel.addEventListener("error", onError);

      // Guard in case buffer drained before listener attached
      if (channel.bufferedAmount <= LOW_WATER_MARK) {
        cleanup();
        resolve();
      }
    });
  }

  if (channel.readyState !== "open") {
    throw new Error("Connection closed before send");
  }

  channel.send(data);
}
