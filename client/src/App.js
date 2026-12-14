import React, { useState, useEffect, useRef } from "react";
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
  const [transition, setTransition] = useState(null);
  const transitionTimer = useRef(null);
  const busy = useRef(false);
  useEffect(() => () => clearTimeout(transitionTimer.current), []);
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

  const navigate = (target) => {
    if (busy.current) return;
    if (target === "sender") {
      clearCodeFromUrl();
      setInitialCode("");
      setSessionCreatedAt(null);
    }
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      setPage(target);
      return;
    }
    busy.current = true;
    setTransition({ target, phase: "suck" });
    transitionTimer.current = setTimeout(() => {
      setPage(target);
      setTransition({ target, phase: "reveal" });
      transitionTimer.current = setTimeout(() => {
        setTransition(null);
        busy.current = false;
      }, 420);
    }, 760);
  };

  const handleBack = () => {
    clearTimeout(transitionTimer.current);
    busy.current = false;
    clearCodeFromUrl();
    setInitialCode("");
    setTransition(null);
    setPage("landing");
  };

  const content = page === "sender" ? (
    <Sender onBack={handleBack} onSessionCreated={setSessionCreatedAt} sessionCreatedAt={sessionCreatedAt} />
  ) : page === "receiver" ? (
    <Receiver onBack={handleBack} initialCode={initialCode} />
  ) : (
    <LandingPage onGoSender={() => navigate("sender")} onGoReceiver={() => navigate("receiver")} />
  );

  return (
    <div className={"whirlpool-stage" + (transition ? " whirlpool-" + transition.phase + " whirlpool-" + transition.target : "")}>
      <div className="whirlpool-page" inert={transition?.phase === "suck" ? true : undefined}>{content}</div>
      {transition && (
        <div className="whirlpool-overlay" aria-hidden="true">
          <svg viewBox="-250 -250 500 500" className="whirlpool-water">
            <defs>
              <linearGradient id="whirlpool-stream" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stopColor="#a4d5bb" stopOpacity="0" />
                <stop offset=".35" stopColor="#73b69a" stopOpacity=".55" />
                <stop offset=".7" stopColor="#eafff4" stopOpacity=".9" />
                <stop offset="1" stopColor="#31785e" stopOpacity=".8" />
              </linearGradient>
              <radialGradient id="whirlpool-depth">
                <stop offset="0" stopColor="#123e30" stopOpacity=".85" />
                <stop offset=".23" stopColor="#286b51" stopOpacity=".56" />
                <stop offset=".58" stopColor="#9acdb2" stopOpacity=".22" />
                <stop offset="1" stopColor="#c4e5d2" stopOpacity="0" />
              </radialGradient>
            </defs>
            <circle r="240" fill="url(#whirlpool-depth)" />
            {[0, 60, 120, 180, 240, 300].map(angle => (
              <g key={angle} transform={"rotate(" + angle + ")"}>
                <path d="M -232 -65 C -125 -250 135 -217 190 -63 C 240 75 98 174 -24 131 C -120 95 -105 -27 -31 -48 C 29 -69 71 -7 39 29 C 24 47 -10 42 -13 12 C -15 0 -3 -4 0 0" fill="none" stroke="url(#whirlpool-stream)" strokeWidth="22" strokeLinecap="round" />
                <path d="M -232 -65 C -125 -250 135 -217 190 -63 C 240 75 98 174 -24 131 C -120 95 -105 -27 -31 -48 C 29 -69 71 -7 39 29 C 24 47 -10 42 -13 12 C -15 0 -3 -4 0 0" fill="none" stroke="#f1fff8" strokeOpacity=".63" strokeWidth="2" />
              </g>
            ))}
          </svg>
        </div>
      )}
    </div>
  );
}
