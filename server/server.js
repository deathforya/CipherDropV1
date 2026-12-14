import "dotenv/config";
import http from "http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "url";
import { Server } from "socket.io";
import cors from "cors";
import express from "express";
import { createMeteredRelayResolver } from "./utils/metered.js";
import {
  createSession,
  getSession,
  deleteSession,
  cleanupExpiredSessions,
  removeSocketFromSessions,
  getActiveSessionCount,
  getSessionDurationMs,
} from "./utils/sessions.js";

const DEFAULT_STUN_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:global.stun.twilio.com:3478" },
];

const MAX_FILE_SIZE_BYTES =
  Number(process.env.MAX_FILE_SIZE_BYTES) || 1024 * 1024 * 1024; // 1 GB default

function parseCorsOrigin(rawOrigin) {
  if (!rawOrigin || rawOrigin.trim() === "*") {
    return "*";
  }
  const origins = rawOrigin
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  return origins.length === 1 ? origins[0] : origins;
}

export function createCipherDropServer() {
  const corsOrigin = parseCorsOrigin(process.env.CORS_ORIGIN);
  const resolveMeteredRelay = createMeteredRelayResolver();

  const app = express();
  if (process.env.TRUST_PROXY_HOPS) app.set("trust proxy", Number(process.env.TRUST_PROXY_HOPS));
  const limits = new Map();
  function allow(key, max, windowMs = 60000) {
    const now = Date.now();
    let entry = limits.get(key);
    if (!entry || entry.until <= now) {
      if (!entry && limits.size >= 10000) return false;
      entry = { count: 0, until: now + windowMs };
      limits.set(key, entry);
    }
    return ++entry.count <= max;
  }
  const rateLimit = (scope, max) => (req, res, next) => {
    if (allow(scope + ":" + req.ip, max)) return next();
    res.set("Retry-After", "60").status(429).json({ ok: false, error: "Too many requests. Try again in a minute." });
  };
  app.use(cors({ origin: corsOrigin }));
  app.use(express.json({ limit: "16kb" }));

  const server = http.createServer(app);
  const io = new Server(server, {
    cors: { origin: corsOrigin },
    maxHttpBufferSize: 1e5, // 100 KB ceiling protects free-tier RAM
    pingInterval: 25000,
    pingTimeout: 20000,
  });

  if (process.env.SERVE_CLIENT === "true") {
    const clientBuild = fileURLToPath(new URL("../client/build", import.meta.url));
    app.use(express.static(clientBuild));
  }
  app.get("/", (_req, res) => {
    res.json({ ok: true, service: "cipherdrop-signaling" });
  });

  app.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      status: "healthy",
      activeSessions: getActiveSessionCount(),
      uptimeSeconds: Math.floor(process.uptime()),
    });
  });

  app.get("/api/ice-servers", (_req, res) => {
    res.set("Cache-Control", "no-store");
    return res.json({ iceServers: DEFAULT_STUN_SERVERS });
  });

  app.post("/api/create-session", rateLimit("create", 20), (req, res) => {
    const { fileName, size, type } = req.body || {};

    if (typeof fileName !== "string" || !fileName.trim()) {
      return res.status(400).json({ ok: false, error: "Valid fileName is required" });
    }

    if (!Number.isSafeInteger(size) || size < 0) {
      return res.status(400).json({ ok: false, error: "Valid file size is required" });
    }

    if (size > MAX_FILE_SIZE_BYTES) {
      return res.status(413).json({
        ok: false,
        error: `File exceeds maximum allowed size (${Math.round(
          MAX_FILE_SIZE_BYTES / (1024 * 1024)
        )} MB)`,
      });
    }

    const fileMeta = {
      fileName: fileName.trim(),
      size,
      type: typeof type === "string" ? type : "",
    };

    const senderToken = randomBytes(32).toString("hex");
    const code = createSession(fileMeta, senderToken);
    if (!code) {
      return res
        .status(503)
        .json({ ok: false, error: "Server busy. Please try again shortly." });
    }

    return res.json({
      code,
      senderToken,
      fileMeta,
      expiresInMs: getSessionDurationMs(),
    });
  });

  app.post("/api/check-session", rateLimit("check", 30), (req, res) => {
    const { code } = req.body || {};
    const trimmed = typeof code === "string" ? code.trim() : "";
    if (!trimmed) {
      return res.json({ ok: false, reason: "invalid_or_expired" });
    }

    const s = getSession(trimmed);
    if (!s) {
      return res.json({ ok: false, reason: "invalid_or_expired" });
    }

    if (s.receiverSocket && io.sockets.sockets.get(s.receiverSocket)) {
      return res.json({ ok: false, reason: "session_full" });
    }

    return res.json({
      ok: true,
      fileMeta: s.fileMeta,
      expiresAt: s.createdAt + getSessionDurationMs(),
    });
  });

  // Return JSON errors for malformed JSON request bodies
  app.use((err, _req, res, next) => {
    if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
      return res.status(400).json({ ok: false, error: "Invalid JSON payload" });
    }
    return next(err);
  });

  io.on("connection", (socket) => {
    socket.on("join-session", (data = {}) => {
      const { code: rawCode, role, senderToken } = data && typeof data === "object" ? data : {};
      const ip = app.get("trust proxy fn") && Number(process.env.TRUST_PROXY_HOPS) === 1 ? (String(socket.handshake.headers["x-forwarded-for"] || "").split(",").pop().trim() || socket.handshake.address) : socket.handshake.address;
      if (!allow("join:" + ip, 60) || !allow("socket:" + socket.id, 15)) {
        socket.emit("session-not-found");
        return;
      }
      const code = typeof rawCode === "string" ? rawCode.trim() : "";
      if (!code || (role !== "sender" && role !== "receiver")) {
        socket.emit("session-not-found");
        return;
      }

      const s = getSession(code);
      if (!s) {
        socket.emit("session-not-found");
        return;
      }

      if (socket.data.sessionCode && socket.data.sessionCode !== code) { socket.emit("session-full"); return; }
      if (role === "sender") {
        if (typeof senderToken !== "string" || !(/^[a-f0-9]{64}$/).test(senderToken) || !s.senderToken || !timingSafeEqual(Buffer.from(senderToken, "utf8"), Buffer.from(s.senderToken, "utf8"))) {
          socket.emit("session-not-found");
          return;
        }
        if (s.receiverSocket === socket.id) return;
        if (s.senderSocket && s.senderSocket !== socket.id && io.sockets.sockets.get(s.senderSocket)) {
          socket.emit("session-full");
          return;
        }
        s.senderSocket = socket.id;
      } else {
        if (s.senderSocket === socket.id || !s.senderSocket) { socket.emit("session-not-found"); return; }
        if (s.receiverSocket && s.receiverSocket !== socket.id && io.sockets.sockets.get(s.receiverSocket)) {
          socket.emit("session-full");
          return;
        }
        s.receiverSocket = socket.id;
      }

      socket.data.sessionCode = code;
      socket.join(code);

      // Only start key exchange & WebRTC once BOTH peers are in the room
      if (s.senderSocket && s.receiverSocket) {
        s.pairedAt ||= Date.now();
        io.to(code).emit("session-ready", s.fileMeta);
      }
    });

    socket.on("metered-ice-servers", async (rawCode, reply) => {
      if (typeof reply !== "function") return;
      const code = typeof rawCode === "string" ? rawCode.trim() : "";
      const session = getSession(code);
      if (
        !session?.senderSocket || !session.receiverSocket ||
        session.senderSocket === session.receiverSocket || !socket.rooms.has(code) ||
        (session.senderSocket !== socket.id && session.receiverSocket !== socket.id)
      ) {
        reply({ iceServers: [] });
        return;
      }

      const iceServers = await resolveMeteredRelay();
      reply({ iceServers });
    });

    socket.on("signal", (data = {}) => {
      const { code: rawCode, payload } = data && typeof data === "object" ? data : {};
      const code = typeof rawCode === "string" ? rawCode.trim() : "";
      if (!code || !payload || !socket.rooms.has(code)) {
        return;
      }
      socket.to(code).emit("signal", payload);
    });

    socket.on("public-key", (data) => {
      const rooms = [...socket.rooms];
      const explicitCode =
        data && typeof data === "object" && typeof data.code === "string"
          ? data.code.trim()
          : null;
      const code =
        explicitCode && socket.rooms.has(explicitCode)
          ? explicitCode
          : rooms.find((r) => r !== socket.id);

      if (!code) return;

      const publicKey =
        explicitCode && data.publicKey ? data.publicKey : data;
      socket.to(code).emit("public-key", publicKey);
    });

    socket.on("cleanup-session", (data = {}) => {
      const { code: rawCode } = data && typeof data === "object" ? data : {};
      const code = typeof rawCode === "string" ? rawCode.trim() : "";
      if (!code) return;
      const s = getSession(code);
      if (s && (s.senderSocket === socket.id || s.receiverSocket === socket.id)) {
        deleteSession(code);
      }
    });

    socket.on("disconnect", () => {
      const affected = removeSocketFromSessions(socket.id);
      for (const { code, role, peerSocketId } of affected) {
        if (peerSocketId) {
          io.to(code).emit("peer-disconnected", { role });
        }
      }
    });
  });

  const cleanupInterval = setInterval(() => {
    cleanupExpiredSessions();
    const now = Date.now();
    for (const [key, entry] of limits) if (entry.until <= now) limits.delete(key);
  }, 30_000);
  cleanupInterval.unref();

  function close() {
    clearInterval(cleanupInterval);
    return new Promise((resolve) => {
      io.close(() => {
        server.close(() => resolve());
      });
    });
  }

  return { app, server, io, close };
}

const isMainModule =
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
  const PORT = Number(process.env.PORT) || 5000;
  const { server, close } = createCipherDropServer();

  server.listen(PORT, () => {
    console.log(`CipherDrop signaling server listening on port ${PORT}`);
  });

  const shutdown = async () => {
    await close();
    process.exit(0);
  };

  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
