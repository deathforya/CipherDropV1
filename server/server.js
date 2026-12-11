import "dotenv/config";
import http from "http";
import { fileURLToPath, pathToFileURL } from "url";
import { Server } from "socket.io";
import cors from "cors";
import express from "express";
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
  { urls: "stun:stun.cloudflare.com:3478" },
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

function getStaticTurnServers() {
  const rawUrls = process.env.TURN_URLS || process.env.TURN_URL;
  const username = process.env.TURN_USERNAME || process.env.TURN_USER;
  const credential = process.env.TURN_CREDENTIAL || process.env.TURN_PASS;

  if (!rawUrls) return [];

  const urls = rawUrls
    .split(",")
    .map((u) => u.trim())
    .filter(Boolean);

  if (urls.length === 0) return [];

  const entry = { urls: urls.length === 1 ? urls[0] : urls };
  if (username) entry.username = username;
  if (credential) entry.credential = credential;
  return [entry];
}

async function generateCloudflareIceServers() {
  const { CF_TURN_KEY_ID: keyId, CF_TURN_API_TOKEN: secret } = process.env;
  if (!keyId || !secret) return [];

  const configuredTtl = Number(process.env.CF_TURN_TTL_SECONDS);
  const ttl = Number.isInteger(configuredTtl) && configuredTtl > 0 ? configuredTtl : 3600;

  try {
    const response = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ttl }),
        signal: AbortSignal.timeout(5000),
      }
    );
    if (!response.ok) {
      console.warn("Cloudflare TURN API returned:", response.status);
      return [];
    }

    const { iceServers } = await response.json();
    if (Array.isArray(iceServers)) return iceServers;
    console.warn("Cloudflare TURN API returned an invalid ICE server list");
  } catch (error) {
    console.warn("Cloudflare TURN request failed:", error.name);
  }
  return [];
}

export function createCipherDropServer() {
  const corsOrigin = parseCorsOrigin(process.env.CORS_ORIGIN);

  const app = express();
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
    const iceServers = [...DEFAULT_STUN_SERVERS, ...getStaticTurnServers()];
    res.set("Cache-Control", "no-store");
    return res.json({ iceServers });
  });

  app.post("/api/create-session", (req, res) => {
    const { fileName, size, type } = req.body || {};

    if (typeof fileName !== "string" || !fileName.trim()) {
      return res.status(400).json({ ok: false, error: "Valid fileName is required" });
    }

    if (typeof size !== "number" || !Number.isFinite(size) || size < 0) {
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

    const code = createSession(fileMeta);
    if (!code) {
      return res
        .status(503)
        .json({ ok: false, error: "Server busy. Please try again shortly." });
    }

    return res.json({
      code,
      fileMeta,
      expiresInMs: getSessionDurationMs(),
    });
  });

  app.post("/api/check-session", (req, res) => {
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
    socket.on("join-session", ({ code: rawCode, role } = {}) => {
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

      if (role === "sender") {
        if (s.senderSocket && s.senderSocket !== socket.id && io.sockets.sockets.get(s.senderSocket)) {
          socket.emit("session-full");
          return;
        }
        s.senderSocket = socket.id;
      } else {
        if (s.receiverSocket && s.receiverSocket !== socket.id && io.sockets.sockets.get(s.receiverSocket)) {
          socket.emit("session-full");
          return;
        }
        s.receiverSocket = socket.id;
      }

      socket.join(code);

      // Only start key exchange & WebRTC once BOTH peers are in the room
      if (s.senderSocket && s.receiverSocket) {
        io.to(code).emit("session-ready", s.fileMeta);
      }
    });

    socket.on("relay-ice-servers", async (rawCode, reply) => {
      if (typeof reply !== "function") return;
      const code = typeof rawCode === "string" ? rawCode.trim() : "";
      const session = getSession(code);
      if (
        !session?.senderSocket || !session.receiverSocket ||
        session.senderSocket === session.receiverSocket || !socket.rooms.has(code)
      ) {
        reply({ iceServers: [] });
        return;
      }

      const role = session.senderSocket === socket.id ? "sender" : "receiver";
      if (role === "receiver" && session.receiverSocket !== socket.id) {
        reply({ iceServers: [] });
        return;
      }

      session.relayCredentials ??= {};
      session.relayCredentials[role] ??= generateCloudflareIceServers();
      const iceServers = await session.relayCredentials[role];
      reply({ iceServers });
    });

    socket.on("signal", ({ code: rawCode, payload } = {}) => {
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

    socket.on("cleanup-session", ({ code: rawCode } = {}) => {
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
