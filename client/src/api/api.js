import axios from "axios";

const API = axios.create({
  baseURL: (process.env.REACT_APP_API_URL || "http://localhost:5000"), // Local backend by default
});

// Create a new file-sharing session (sender)
export const createSession = (fileMeta) =>
  API.post("/api/create-session", fileMeta);

// Check if a session code exists (receiver)
export const checkSession = (code) =>
  API.post("/api/check-session", { code });

export default API;
