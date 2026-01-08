// client/src/utils/receiverConnection.js
import { createPeerConnection } from "./webrtc";

export async function setupReceiverPeerConnection({
  sessionCode,
  socket,
  offer,
  onMessage,
  onConnectionStateChange,
  onPathChange,
  iceQueue,
}) {
  const pc = createPeerConnection(onMessage, ({ type, candidate, state, path }) => {
    if (type === "ice" && candidate) {
      socket.emit("signal", {
        code: sessionCode,
        payload: {
          type: "ice",
          candidate,
        },
      });
    }
    if (type === "state") onConnectionStateChange?.(state);
    if (type === "path") onPathChange?.(path);
  });

  pc.ondatachannel = (event) => {
    const channel = event.channel;
    channel.binaryType = "arraybuffer";
    channel.onmessage = (e) => onMessage(e);
    channel.onerror = console.error;
    channel.onclose = () => console.warn("Receiver DC closed");
  };

  await pc.setRemoteDescription(new RTCSessionDescription(offer));

  if (Array.isArray(iceQueue) && iceQueue.length > 0) {
    for (const c of iceQueue) {
      try {
        await pc.addIceCandidate(c);
      } catch (err) {
        console.warn("ICE queue add fail", err);
      }
    }
    iceQueue.length = 0;
  }

  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);

  socket.emit("signal", {
    code: sessionCode,
    payload: {
      type: "answer",
      sdp: answer,
    },
  });

  return pc;
}
