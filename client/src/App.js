import React, { useState, useEffect } from "react";
import LandingPage from "./components/LandingPage";
import Sender from "./components/Sender";
import Receiver from "./components/Receiver";
import { wakeServer } from "./api/api";

function getInitialRoute() {
  try {
    const params = new URLSearchParams(window.location.search);
    const code = params.get("code")?.trim();
    if (code && /^\d{6}$/.test(code)) {
      return { page: "receiver", initialCode: code };
    }
  } catch {
    // Ignore URL parsing errors in non-browser test environments
  }
  return { page: "landing", initialCode: "" };
}

export default function App() {
  const initial = getInitialRoute();
  const [page, setPage] = useState(initial.page);
  const [initialCode, setInitialCode] = useState(initial.initialCode);
  const [sessionCreatedAt, setSessionCreatedAt] = useState(null);

  // Silently wake free-tier backend on initial load so cold starts don't delay users
  useEffect(() => {
    Promise.resolve(wakeServer()).catch(() => {});
  }, []);

  const clearCodeFromUrl = () => {
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has("code")) {
        url.searchParams.delete("code");
        window.history.replaceState({}, "", url.pathname + url.search);
      }
    } catch {
      // Ignore in test environments
    }
  };

  const handleGoSender = () => {
    clearCodeFromUrl();
    setInitialCode("");
    setSessionCreatedAt(null);
    setPage("sender");
  };

  const handleGoReceiver = () => {
    setPage("receiver");
  };

  const handleBack = () => {
    clearCodeFromUrl();
    setInitialCode("");
    setPage("landing");
  };

  if (page === "sender") {
    return (
      <Sender
        onBack={handleBack}
        onSessionCreated={(timestamp) => setSessionCreatedAt(timestamp)}
        sessionCreatedAt={sessionCreatedAt}
      />
    );
  }

  if (page === "receiver") {
    return <Receiver onBack={handleBack} initialCode={initialCode} />;
  }

  return (
    <LandingPage
      onGoSender={handleGoSender}
      onGoReceiver={handleGoReceiver}
    />
  );
}
