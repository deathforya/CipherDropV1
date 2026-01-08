// client/src/utils/signal.js
// Small helper for socket.io signaling

import io from "socket.io-client";

export function createSignalingSocket(BACKEND_URL) {
  return io(BACKEND_URL, {
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
    reconnectionAttempts: Infinity,
    timeout: 10000,
  });
}
