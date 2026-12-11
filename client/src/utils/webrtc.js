const STUN_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:global.stun.twilio.com:3478" },
];

export const CONNECTION_ATTEMPTS = [
  { iceServers: [], timeoutMs: 2200 },
  { iceServers: STUN_SERVERS, timeoutMs: 10000 },
  { iceServers: STUN_SERVERS, timeoutMs: 18000 },
];

export const METERED_RELAY_ATTEMPT = CONNECTION_ATTEMPTS.length + 1;
export const METERED_RELAY_TIMEOUT_MS = 25000;
export const DIRECT_CONNECTION_ERROR =
  "Could not connect. Try putting both devices on the same Wi-Fi or switching networks.";

export async function getMeteredIceServers(socket, code) {
  if (!socket?.connected) return [];
  try {
    const { iceServers } = await socket.timeout(6500).emitWithAck("metered-ice-servers", code);
    return Array.isArray(iceServers) && iceServers.length > 0
      ? [...STUN_SERVERS, ...iceServers]
      : [];
  } catch {
    return [];
  }
}

export function createPeerConnection(onData, onState, iceServers = []) {
  const pc = new RTCPeerConnection({
    iceServers,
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
    channel.onclose = () => onState?.({ type: "channelClosed" });
    channel.onerror = () => onState?.({ type: "channelError" });
  };

  pc.onconnectionstatechange = () => {
    onState?.({ type: "state", state: pc.connectionState });
  };

  return pc;
}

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

    if (types.includes("relay")) return "Metered relay";
    if (types.includes("srflx")) return "Direct with STUN";
    if (types.includes("host") || types.includes("prflx")) return "Direct P2P";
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
