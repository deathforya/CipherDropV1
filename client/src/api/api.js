export const API_URL = (
  process.env.REACT_APP_API_URL ||
  (process.env.NODE_ENV === "production" ? "" : "http://localhost:5000")
).replace(/\/+$/, "");

const REQUEST_TIMEOUT_MS = 35000; // Generous timeout for free-tier cold starts

async function request(path, options = {}) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(`${API_URL}${path}`, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...(options.headers || {}),
      },
      signal: controller.signal,
    });

    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { error: text };
    }

    if (!response.ok) {
      const err = new Error(data?.error || `Request failed (${response.status})`);
      err.response = { status: response.status, data };
      throw err;
    }

    return { data };
  } catch (err) {
    if (err.name === "AbortError") {
      throw new Error("Server request timed out. Please try again.");
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

// Create a new file-sharing session (sender)
export const createSession = (fileMeta) =>
  request("/api/create-session", {
    method: "POST",
    body: JSON.stringify(fileMeta),
  });

// Check if a session code exists (receiver)
export const checkSession = (code) =>
  request("/api/check-session", {
    method: "POST",
    body: JSON.stringify({ code }),
  });

// Fetch STUN and any legacy static TURN configuration.
export const getIceServers = () => request("/api/ice-servers");

// Wake up free-tier backend if sleeping
export const wakeServer = () => request("/api/health");
