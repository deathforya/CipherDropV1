// server/quic-server.js
// WebTransport QUIC relay for CipherDrop

import fs from "fs";
import { HttpServer } from "@fails-components/webtransport";
import dotenv from "dotenv";

dotenv.config();

const CERT_PATH = process.env.CERT_PATH || "../client/cert.pem";
const KEY_PATH = process.env.KEY_PATH || "../client/key.pem";
const QUIC_PORT = parseInt(process.env.QUIC_PORT || "4000", 10);
const HOST = process.env.QUIC_HOST || "0.0.0.0";
const SECRET = process.env.QUIC_SECRET || "cipherdrop-secret";

async function startServer() {
  let cert, key;
  try {
    cert = fs.readFileSync(CERT_PATH);
    key = fs.readFileSync(KEY_PATH);
  } catch (err) {
    console.error("❌ Failed to load certificates for WebTransport server:", err.message);
    process.exit(1);
  }

  const server = new HttpServer({
    port: QUIC_PORT,
    host: HOST,
    secret: SECRET,
    cert: cert,
    privKey: key,
  });

  const sessions = new Map();

  server.startServer();
  console.log(`✅ WebTransport server listening on ${HOST}:${QUIC_PORT}`);

  const sessionStream = server.sessionStream("/transport");
  const reader = sessionStream.getReader();

  while (true) {
    try {
      const { value: session, done } = await reader.read();
      if (done) break;

      handleSession(session, sessions);
    } catch (err) {
      console.error("❌ Error reading session stream:", err);
    }
  }
}

async function handleSession(session, sessions) {
  try {
    await session.ready;
    const url = new URL(session.header[":path"], `https://${session.header[":authority"] || "localhost"}`);
    const code = url.searchParams.get("code");
    const role = url.searchParams.get("role");

    if (!code || !role) {
      console.warn("⚠️ WebTransport session rejected: missing code or role");
      session.close();
      return;
    }

    console.log(`🚀 WebTransport session: ${role} joined ${code}`);

    if (!sessions.has(code)) {
      sessions.set(code, { sender: null, receiver: null });
    }

    const entry = sessions.get(code);

    if (role === "sender") {
      entry.sender = session;
    } else if (role === "receiver") {
      entry.receiver = session;
    }

    // Pipe when both available
    if (entry.sender && entry.receiver) {
      console.log(`🔗 Piping WebTransport streams for session ${code}`);
      pipeStreams(entry.sender, entry.receiver, code);
      pipeStreams(entry.receiver, entry.sender, code);
    }

    session.closed.then(() => {
      console.log(`📉 WebTransport session closed: ${role} for ${code}`);
      if (role === "sender") entry.sender = null;
      if (role === "receiver") entry.receiver = null;
      if (!entry.sender && !entry.receiver) {
        sessions.delete(code);
      }
    }).catch(err => {
      console.error(`❌ WebTransport session error (${role}, ${code}):`, err);
    });

  } catch (err) {
    console.error("❌ WebTransport session handling error:", err);
  }
}

function pipeStreams(from, to, code) {
  (async () => {
    try {
      const reader = from.incomingBidirectionalStreams.getReader();
      while (true) {
        const { value: stream, done } = await reader.read();
        if (done) break;

        console.log(`🌊 BiDi stream received in session ${code}, relaying...`);
        const out = await to.createBidirectionalStream();

        stream.readable.pipeTo(out.writable).catch(err => {
          console.error(`❌ Stream pipe error in session ${code}:`, err);
        });
        out.readable.pipeTo(stream.writable).catch(err => {
          console.error(`❌ Reverse stream pipe error in session ${code}:`, err);
        });
      }
    } catch (err) {
      console.error(`❌ pipeStreams error in session ${code}:`, err);
    }
  })();
}

startServer().catch(err => {
  console.error("❌ Failed to start WebTransport server:", err);
});
