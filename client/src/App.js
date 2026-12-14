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
  const [entryDirection, setEntryDirection] = useState("");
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
    setEntryDirection("send");
    setPage("sender");
  };

  const handleGoReceiver = () => {
    setEntryDirection("receive");
    setPage("receiver");
  };

  const handleBack = () => {
    clearCodeFromUrl();
    setInitialCode("");
    setEntryDirection("");
    setPage("landing");
  };

  if (page === "sender") {
    return (
      <div className="route-stage">
      {entryDirection && <div className={"route-water route-water-" + entryDirection} aria-hidden="true"><i /><i /><i /></div>}
      <Sender
        onBack={handleBack}
        onSessionCreated={(timestamp) => setSessionCreatedAt(timestamp)}
        sessionCreatedAt={sessionCreatedAt}
      />
      </div>
    );
  }

  if (page === "receiver") {
    return <div className="route-stage">{entryDirection && <div className={"route-water route-water-" + entryDirection} aria-hidden="true"><i /><i /><i /></div>}<Receiver onBack={handleBack} initialCode={initialCode} /></div>;
  }

  return (
    <LandingPage
      onGoSender={handleGoSender}
      onGoReceiver={handleGoReceiver}
    />
  );
}
