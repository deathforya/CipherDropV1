import crypto from "crypto";

const DEFAULT_SESSION_DURATION_MS = 3 * 60 * 1000; // 3 minutes
const MAX_ACTIVE_SESSIONS = Number(process.env.MAX_ACTIVE_SESSIONS) || 1000;

const sessions = new Map();
const ACTIVE_SESSION_DURATION_MS=2*60*60*1000;
function expiresAt(s){return s.pairedAt ? s.pairedAt+ACTIVE_SESSION_DURATION_MS : s.createdAt+getSessionDurationMs();}

export function getSessionDurationMs() {
  const configured = Number(process.env.SESSION_DURATION_MS);
  return Number.isFinite(configured) && configured > 0
    ? configured
    : DEFAULT_SESSION_DURATION_MS;
}

function generateUniqueCode() {
  for (let attempt = 0; attempt < 20; attempt++) {
    const code = crypto.randomInt(100000, 1000000).toString();
    if (!sessions.has(code)) {
      return code;
    }
  }
  return null;
}

export function sanitizeFileMeta(raw = {}) {
  const fileName =
    typeof raw.fileName === "string" && raw.fileName.trim()
      ? raw.fileName.trim().slice(0, 255)
      : "unnamed-file";
  const size =
    typeof raw.size === "number" && Number.isFinite(raw.size) && raw.size >= 0
      ? raw.size
      : 0;
  const type =
    typeof raw.type === "string" ? raw.type.slice(0, 128) : "";

  return { fileName, size, type };
}

export function createSession(fileMeta, senderToken = null) {
  cleanupExpiredSessions();

  if (sessions.size >= MAX_ACTIVE_SESSIONS) {
    return null;
  }

  const code = generateUniqueCode();
  if (!code) {
    return null;
  }

  const sanitizedMeta = sanitizeFileMeta(fileMeta);
  sessions.set(code, {
    senderSocket: null,
    receiverSocket: null,
    fileMeta: sanitizedMeta,
    senderToken,
    createdAt: Date.now(),
  });

  return code;
}

export function getSession(code) {
  if (typeof code !== "string") return null;
  const normalized = code.trim();
  const s = sessions.get(normalized);
  if (!s) return null;

  if (Date.now() > expiresAt(s)) {
    sessions.delete(normalized);
    return null;
  }

  return s;
}

export function deleteSession(code) {
  if (typeof code !== "string") return false;
  return sessions.delete(code.trim());
}

export function cleanupExpiredSessions() {
  const now = Date.now();
  let removed = 0;

  for (const [code, s] of sessions.entries()) {
    if (now > expiresAt(s)) {
      sessions.delete(code);
      removed++;
    }
  }

  return removed;
}

export function removeSocketFromSessions(socketId) {
  const affected = [];

  for (const [code, s] of sessions.entries()) {
    let role = null;
    if (s.senderSocket === socketId) {
      s.senderSocket = null;
      role = "sender";
    } else if (s.receiverSocket === socketId) {
      s.receiverSocket = null;
      role = "receiver";
    }

    if (role) {
      const peerSocketId = role === "sender" ? s.receiverSocket : s.senderSocket;
      affected.push({ code, role, peerSocketId });

      // Free memory immediately when sender leaves or both peers are gone
      if (!s.senderSocket && !s.receiverSocket) {
        sessions.delete(code);
      } else if (role === "sender" && !s.receiverSocket) {
        sessions.delete(code);
      }
    }
  }

  return affected;
}

export function getActiveSessionCount() {
  return sessions.size;
}

export function clearAllSessions() {
  sessions.clear();
}
