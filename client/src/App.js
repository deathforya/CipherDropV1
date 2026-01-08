// src/App.js
import React, { useEffect } from "react";
import { Routes, Route, useLocation } from "react-router-dom";

import LandingPage from "./components/LandingPage";
import Sender from "./components/Sender";
import Receiver from "./components/Receiver";

export default function App() {
  const location = useLocation();

  // Auto SEO Page Title
  useEffect(() => {
    switch (location.pathname) {
      case "/send":
        document.title = "Send Secure File • CipherDrop";
        break;
      case "/receive":
        document.title = "Receive Secure File • CipherDrop";
        break;
      default:
        document.title = "CipherDrop • Secure File Transfer";
    }
  }, [location.pathname]);

  return (
    <Routes>
      <Route path="/" element={<LandingPage />} />
      <Route path="/send" element={<Sender />} />
      <Route path="/receive" element={<Receiver />} />
      <Route path="*" element={<LandingPage />} />
    </Routes>
  );
}
