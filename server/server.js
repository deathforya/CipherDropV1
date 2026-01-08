// server/server.js
import http from "http";
import { Server } from "socket.io";
import cors from "cors";
import express from "express";
import rateLimit from "express-rate-limit";
import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";
import {
  createSession,
  getSession,
  deleteSession,
  cleanupExpiredSessions,
} from "./utils/sessions.js";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json());

// QUIC / WebTransport required headers
app.use((req, res, next) => {
  res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  next();
});

// CORS
app.use(cors({ origin: "*" }));

// ---- Rate Limiting ----
const createSessionLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 50,
  message: { error: "Too many sessions created, please try again later." },
});

const checkSessionLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 200,
  message: { error: "Too many code checks, slow down and try again." },
});

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*" },
});

// Serve frontend build files
const buildPath = path.join(__dirname, "../client/build");
app.use(express.static(buildPath));

// --------------------------
// 🔥 REST API ROUTES
// --------------------------

// Configuration endpoint for clients
app.get("/api/config", (req, res) => {
  res.json({
    quicUrl: process.env.QUIC_URL || `https://${req.hostname}:4000`,
    // If you use self-signed certs in dev, you need to provide the hash here
    // example: certHash: "sha256-..."
  });
});

// Sender: create session
app.post("/api/create-session", createSessionLimiter, (req, res) => {
  const { fileName, size, type } = req.body;
  if (!fileName || size === undefined) {
    return res.status(400).json({ error: "Missing file metadata" });
  }
  const fileMeta = { fileName, size, type };

  const code = createSession(fileMeta);
  console.log(`✅ Session created: ${code} (${fileName}, ${size} bytes)`);

  return res.json({ code, fileMeta });
});

// Receiver: check session code
app.post("/api/check-session", checkSessionLimiter, (req, res) => {
  const { code } = req.body;
  const s = getSession(code);

  if (!s) return res.json({ ok: false });

  return res.json({ ok: true, fileMeta: s.fileMeta });
});

// Receiver: get session details
app.get("/api/session/details/:code", (req, res) => {
  const { code } = req.params;
  const s = getSession(code);

  if (!s) return res.json({ ok: false });

  return res.json({ ok: true, fileMeta: s.fileMeta });
});

// Root route - serve frontend
app.get("(.*)", (req, res) => {
  if (req.path.startsWith("/api")) {
    return res.status(404).json({ error: "API route not found" });
  }
  res.sendFile(path.join(buildPath, "index.html"));
});

// --------------------------
// 🔥 SOCKET.IO – WebRTC signaling
// --------------------------

io.on("connection", (socket) => {
  console.log("🔌 Socket connected:", socket.id);

  socket.on("join-session", ({ code, role }) => {
    const s = getSession(code);
    if (!s) {
      console.warn(`⚠️ Socket tried to join non-existent session: ${code}`);
      socket.emit("session-not-found");
      return;
    }

    socket.join(code);

    if (role === "sender") s.senderSocket = socket.id;
    if (role === "receiver") s.receiverSocket = socket.id;

    console.log(`👤 ${role} joined session: ${code}`);

    io.to(code).emit("session-ready", s.fileMeta);
  });

  // Offer / Answer / ICE relay
  socket.on("signal", ({ code, payload }) => {
    socket.to(code).emit("signal", payload);
  });

  // ECDH public key exchange
  socket.on("public-key", (publicKey) => {
    const rooms = [...socket.rooms];
    const code = rooms.find((r) => r !== socket.id);

    if (code) socket.to(code).emit("public-key", publicKey);
  });

  // Cancel from sender
  socket.on("transfer-cancel-sender", () => {
    const rooms = [...socket.rooms];
    const code = rooms.find((r) => r !== socket.id);
    if (code) {
      console.log(`❌ Transfer cancelled by sender in: ${code}`);
      socket.to(code).emit("transfer-cancel-sender");
    }
  });

  // Cancel from receiver
  socket.on("transfer-cancel-receiver", () => {
    const rooms = [...socket.rooms];
    const code = rooms.find((r) => r !== socket.id);
    if (code) {
      console.log(`❌ Transfer cancelled by receiver in: ${code}`);
      socket.to(code).emit("transfer-cancel-receiver");
    }
  });

  socket.on("cleanup-session", ({ code }) => {
    console.log(`🧹 Cleaning up session: ${code}`);
    deleteSession(code);
  });

  socket.on("disconnect", () => {
    console.log("🔌 Socket disconnected:", socket.id);
  });
});

// Periodic cleanup of expired sessions
setInterval(() => {
  cleanupExpiredSessions();
}, 60000);

const PORT = process.env.PORT || 5000;
server.listen(PORT, () => console.log(`🚀 Primary server running on port ${PORT}`));

