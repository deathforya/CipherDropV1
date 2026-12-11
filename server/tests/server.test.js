import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createCipherDropServer } from "../server.js";
import {
  createSession,
  getSession,
  deleteSession,
  clearAllSessions,
  cleanupExpiredSessions,
  getActiveSessionCount,
} from "../utils/sessions.js";

describe("sessions utility", () => {
  beforeEach(() => {
    clearAllSessions();
  });

  it("creates unique 6-digit codes and retrieves sanitized metadata", () => {
    const code = createSession({
      fileName: "  secret.pdf  ",
      size: 2048,
      type: "application/pdf",
    });
    assert.match(code, /^\d{6}$/);

    const session = getSession(code);
    assert.ok(session);
    assert.equal(session.fileMeta.fileName, "secret.pdf");
    assert.equal(session.fileMeta.size, 2048);
    assert.equal(getActiveSessionCount(), 1);

    assert.equal(deleteSession(code), true);
    assert.equal(getSession(code), null);
  });

  it("expires sessions when duration has elapsed", async () => {
    process.env.SESSION_DURATION_MS = "30";
    try {
      const code = createSession({ fileName: "temp.txt", size: 10, type: "text/plain" });
      assert.ok(getSession(code));
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(cleanupExpiredSessions(), 1);
      assert.equal(getSession(code), null);
    } finally {
      delete process.env.SESSION_DURATION_MS;
    }
  });
});

describe("signaling HTTP API", () => {
  let srv;
  let baseUrl;

  beforeEach(async () => {
    clearAllSessions();
    srv = createCipherDropServer();
    await new Promise((resolve) => {
      srv.server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = srv.server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    await srv.close();
  });

  it("returns health status", async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.status, "healthy");
  });

  it("returns default STUN servers and optional static TURN servers", async () => {
    process.env.TURN_URLS = "turn:turn.cloudflare.com:3478?transport=udp";
    process.env.TURN_USERNAME = "cf-user";
    process.env.TURN_CREDENTIAL = "cf-pass";
    try {
      const res = await fetch(`${baseUrl}/api/ice-servers`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.ok(Array.isArray(body.iceServers));
      assert.ok(body.iceServers.some((s) => s.urls === "stun:stun.cloudflare.com:3478"));
      assert.ok(
        body.iceServers.some(
          (s) =>
            s.urls === "turn:turn.cloudflare.com:3478?transport=udp" &&
            s.username === "cf-user"
        )
      );
    } finally {
      delete process.env.TURN_URLS;
      delete process.env.TURN_USERNAME;
      delete process.env.TURN_CREDENTIAL;
    }
  });

  it("validates create-session input and checks created sessions", async () => {
    const badRes = await fetch(`${baseUrl}/api/create-session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fileName: "", size: -1 }),
    });
    assert.equal(badRes.status, 400);

    const createRes = await fetch(`${baseUrl}/api/create-session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fileName: "demo.zip", size: 4096, type: "application/zip" }),
    });
    assert.equal(createRes.status, 200);
    const created = await createRes.json();
    assert.match(created.code, /^\d{6}$/);

    const checkRes = await fetch(`${baseUrl}/api/check-session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: created.code }),
    });
    const checked = await checkRes.json();
    assert.equal(checked.ok, true);
    assert.equal(checked.fileMeta.fileName, "demo.zip");
  });
});
