import React, { useState, useEffect, useRef } from "react";
import LandingPage from "./components/LandingPage";
import IOSInstallHint from "./components/IOSInstallHint";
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
  const [sound, setSound] = useState(() => { try { return localStorage.getItem("cipherdrop-sound") === "on"; } catch { return false; } });
  useEffect(() => { try { localStorage.setItem("cipherdrop-sound", sound ? "on" : "off"); } catch {} }, [sound]);
  const [dark, setDark] = useState(() => { try { return localStorage.getItem("cipherdrop-theme") === "dark"; } catch { return false; } });
  useEffect(() => { document.documentElement.dataset.theme = dark ? "dark" : "light"; try { localStorage.setItem("cipherdrop-theme", dark ? "dark" : "light"); } catch {} }, [dark]);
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
      }, 380);
    }, 620);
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
    <div className={"motion-stage" + (transition ? " motion-" + transition.phase + " motion-" + transition.target : "")}>
      <div className="utility-toggles"><button type="button" className="theme-toggle" aria-label={sound ? "Mute completion sound" : "Enable completion sound"} aria-pressed={sound} onClick={() => setSound(value => !value)}>{sound ? "♪" : "♫"}</button><button type="button" className="theme-toggle" aria-label={dark ? "Use light theme" : "Use dark theme"} onClick={() => setDark(value => !value)}>{dark ? "☀" : "☾"}</button></div>
      <div className="motion-page" inert={transition?.phase === "suck" ? true : undefined}>{content}</div>
      <IOSInstallHint active={page === "landing" && !transition} />
      {transition && (
        <div className="motion-overlay" aria-hidden="true">
          <div className="motion-portal">
            <span className="motion-halo" />
            <span className="motion-halo motion-halo-second" />
            <span className="motion-orb"><span>{transition.target === "sender" ? "↑" : "↓"}</span></span>
            {["PDF", "IMG", "ZIP"].map((label, index) => (
              <span className="motion-token" style={{ "--token-index": index }} key={label}><i />{label}</span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
