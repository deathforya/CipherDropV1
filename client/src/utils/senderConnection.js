export async function setupSenderPeerConnection(opts) {
  const {
    sessionCode,
    socket,
    onChannelOpen,
    onChannelMessage,
    onChannelError,
    onChannelClose,
    onConnectionStateChange,
    onPathChange,
  } = opts;

  console.log("🚀 Setting up sender PC");

  const pc = new RTCPeerConnection({
    iceServers: [
      { urls: "stun:stun.l.google.com:19302" },
      {
        urls: `${process.env.REACT_APP_TURN_URL}?transport=udp`,
        username: process.env.REACT_APP_TURN_USER,
        credential: process.env.REACT_APP_TURN_PASS,
      },
    ],
  });

  let connectionPath = "detecting";

  const channel = pc.createDataChannel("file-channel");
  console.log("📡 Sender DataChannel created");

  // Channel events
  channel.binaryType = "arraybuffer";

  channel.onopen = () => {
    console.log("🔗 SENDER DataChannel OPEN");
    onChannelOpen(channel);
  };

  channel.onmessage = (msg) => {
    console.log("📩 SENDER MESSAGE:", msg.data);
    onChannelMessage(msg);
  };

  channel.onerror = (err) => {
    console.error("❌ SENDER DataChannel ERROR:", err);
    onChannelError(err);
  };

  channel.onclose = () => {
    console.warn("⚠ SENDER DataChannel CLOSED");
    onChannelClose();
  };

  // ICE
  pc.onicecandidate = (e) => {
    if (e.candidate) {
      const c = e.candidate.candidate;

      if (c.includes("relay")) connectionPath = "turn";
      else if (c.includes("srflx")) connectionPath = "stun";
      else if (c.includes("host")) connectionPath = "local";

      console.log("📩 SENDER ICE:", c);
      onPathChange(connectionPath);

      socket.emit("signal", {
        code: sessionCode,
        payload: {
          type: "ice",
          candidate: e.candidate,
        },
      });
    }
  };

  pc.onicecandidateerror = (e) => {
    console.error("❌ SENDER ICE ERROR:", e);
  };

  pc.onconnectionstatechange = () => {
    console.log("🔄 SENDER PC State:", pc.connectionState);
    onConnectionStateChange(pc.connectionState);
  };

  // Create Offer
  const offer = await pc.createOffer({
    offerToReceiveAudio: false,
    offerToReceiveVideo: false,
  });

  console.log("📨 SENDER OFFER CREATED");

  await pc.setLocalDescription(offer);

  socket.emit("signal", {
    code: sessionCode,
    payload: {
      type: "offer",
      sdp: offer,
    },
  });

  console.log("📤 SENT OFFER");

  return { pc, channel };
}
