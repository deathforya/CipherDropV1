// FULL DEBUGGING VERSION — WebRTC logs enabled everywhere

export function createPeerConnection(onData, onState) {
  const turnUrl = process.env.REACT_APP_TURN_URL;
  const turnUser = process.env.REACT_APP_TURN_USER;
  const turnPass = process.env.REACT_APP_TURN_PASS;

  console.log("🌐 TURN CONFIG:", { turnUrl, turnUser });

  const iceServers = [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:global.stun.twilio.com:3478" },
  ];

  if (turnUrl && turnUser && turnPass) {
    iceServers.push({
      urls: `${turnUrl}?transport=udp`,
      username: turnUser,
      credential: turnPass,
    });
  } else {
    console.warn("⚠ TURN not configured!");
  }

  console.log("🔧 ICE SERVERS:", iceServers);

  const pc = new RTCPeerConnection({
    iceServers,
    iceTransportPolicy: "all",
  });

  let connectionPath = "detecting";

  // -----------------------------
  // ICE CANDIDATES
  // -----------------------------
  pc.onicecandidate = (event) => {
    if (event.candidate) {
      console.log("📩 ICE candidate:", event.candidate);

      const c = event.candidate.candidate || "";
      if (c.includes("relay")) connectionPath = "turn";
      else if (c.includes("srflx")) connectionPath = "stun";
      else if (c.includes("host")) connectionPath = "local";

      onState?.({ type: "path", path: connectionPath });
      onState?.({ type: "ice", candidate: event.candidate });
    } else {
      console.log("🏁 ICE gathering completed");
    }
  };

  pc.onicecandidateerror = (err) => {
    console.error("❌ ICE CANDIDATE ERROR:", err);
  };

  // -----------------------------
  // CONNECTION STATE CHANGE
  // -----------------------------
  pc.onconnectionstatechange = () => {
    console.log("🔄 PC Connection State:", pc.connectionState);
    onState?.({ type: "state", state: pc.connectionState });
  };

  pc.oniceconnectionstatechange = () => {
    console.log("🔄 ICE State:", pc.iceConnectionState);
  };

  pc.onsignalingstatechange = () => {
    console.log("🔄 Signaling State:", pc.signalingState);
  };

  pc.onnegotiationneeded = () => {
    console.log("📢 Negotiation needed");
  };

  // -----------------------------
  // RECEIVER'S DATA CHANNEL
  // -----------------------------
  pc.ondatachannel = (event) => {
    const channel = event.channel;
    console.log("📡 RECEIVER DataChannel created:", channel.label);

    channel.binaryType = "arraybuffer";

    channel.onopen = () => {
      console.log("🔗 RECEIVER DataChannel OPEN");
    };

    channel.onclose = () => {
      console.warn("⚠ RECEIVER DataChannel CLOSED");
    };

    channel.onerror = (err) => {
      console.error("❌ RECEIVER DataChannel ERROR:", err);
    };

    channel.onmessage = (msg) => {
      console.log("📥 RECEIVER got data:", msg.data);
      onData?.(msg);
    };
  };

  return pc;
}
