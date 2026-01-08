import axios from "axios";

// Determine backend URL
let BACKEND_URL = "";

if (process.env.REACT_APP_BACKEND_URL) {
  BACKEND_URL = process.env.REACT_APP_BACKEND_URL;
} else if (window.location.hostname === "localhost") {
  BACKEND_URL = "http://localhost:5000";
} else {
  BACKEND_URL = "https://cipherdrop.online";
}

// IMPORTANT: backend already serves API at /api
const API = axios.create({
  baseURL: `${BACKEND_URL}/api`,
});

// ---- API calls ----
export const createSession = (fileMeta) =>
  API.post("/create-session", fileMeta);

export const checkSession = (code) =>
  API.post("/check-session", { code });

export const getSessionDetails = (code) =>
  API.get(`/session/details/${code}`);

export const getConfig = () =>
  API.get("/config");

export default API;
