// src/components/LandingPage.jsx
import React from "react";

export default function LandingPage({ onGoSender, onGoReceiver }) {
  return (
    <div className="app-shell">
      {/* Navigation */}
      <nav className="app-nav">
        <div className="app-logo">
          <div className="app-logo-circle">C</div>
          <span className="app-logo-text">CipherDrop</span>
        </div>
        <div className="landing-nav-links">
          <button
            className="landing-nav-link"
            onClick={() => {
              const el = document.getElementById("features");
              if (el) el.scrollIntoView({ behavior: "smooth" });
            }}
          >
            Features
          </button>
          <button
            className="landing-nav-link"
            onClick={() => {
              const el = document.getElementById("security");
              if (el) el.scrollIntoView({ behavior: "smooth" });
            }}
          >
            Security
          </button>
          <button
            className="landing-nav-link"
            onClick={() => {
              const el = document.getElementById("contact");
              if (el) el.scrollIntoView({ behavior: "smooth" });
            }}
          >
            Start
          </button>
          <button className="landing-nav-cta" onClick={onGoSender}>
            Get Started
          </button>
        </div>
      </nav>

      {/* Hero */}
      <main className="landing-hero">
        <div className="landing-hero-inner">
          <div className="landing-pill">
            <span className="landing-pill-text">Peer-to-Peer Encrypted Transfer</span>
          </div>

          <h1 className="landing-hero-title">
            Share files with <span className="landing-hero-highlight">complete security</span>
          </h1>

          <p className="landing-hero-subtitle">
            Direct browser-to-browser transfer encrypted with ECDH + AES-256-GCM. Your files never
            touch server storage.
          </p>

          {/* CTA buttons */}
          <div className="landing-hero-cta-row">
            <button className="landing-hero-cta-primary" onClick={onGoSender}>
              <span className="landing-hero-cta-arrow">→</span>
              Send Files
            </button>
            <button className="landing-hero-cta-secondary" onClick={onGoReceiver}>
              Receive Files
            </button>
          </div>

          {/* Stats */}
          <div className="landing-stats-row">
            <div className="landing-stat-card">
              <div className="landing-stat-value">AES-256</div>
              <div className="landing-stat-label">GCM End-to-End</div>
            </div>
            <div className="landing-stat-card">
              <div className="landing-stat-value">Zero Storage</div>
              <div className="landing-stat-label">Direct WebRTC P2P</div>
            </div>
            <div className="landing-stat-card">
              <div className="landing-stat-value">1 GB</div>
              <div className="landing-stat-label">Per Transfer</div>
            </div>
          </div>
        </div>
      </main>

      {/* Features */}
      <section id="features" className="landing-section">
        <div className="landing-section-inner">
          <h2 className="landing-section-title">Why Choose CipherDrop?</h2>

          <div className="landing-feature-grid">
            <div className="landing-feature-card">
              <div className="landing-feature-icon">🛡️</div>
              <h3 className="landing-feature-title">End-to-End Encrypted</h3>
              <p className="landing-feature-text">
                Ephemeral ECDH P-256 keys derive a fresh AES-256-GCM key in your browser before any
                byte leaves your device.
              </p>
            </div>

            <div className="landing-feature-card">
              <div className="landing-feature-icon">🔒</div>
              <h3 className="landing-feature-title">Zero-Knowledge Signaling</h3>
              <p className="landing-feature-text">
                The signaling server only coordinates 6-digit rooms and WebRTC handshakes — never
                your keys or file data.
              </p>
            </div>

            <div className="landing-feature-card">
              <div className="landing-feature-icon">⚡</div>
              <h3 className="landing-feature-title">Fast Binary Streaming</h3>
              <p className="landing-feature-text">
                Low-memory 64 KB binary WebRTC chunks with automatic flow control and STUN/TURN NAT
                traversal.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Security */}
      <section id="security" className="landing-section landing-section-muted">
        <div className="landing-security-inner">
          <h2 className="landing-section-title">Built for Privacy</h2>
          <p className="landing-security-text">
            CipherDrop uses the browser Web Crypto API and WebRTC DataChannels so transfers stay
            fast, lightweight, and private.
          </p>

          <div className="landing-security-grid">
            <div className="landing-security-item">
              <div className="landing-security-label">✓ ECDH + AES-256-GCM</div>
              <div className="landing-security-sub">Authenticated encryption per chunk</div>
            </div>
            <div className="landing-security-item">
              <div className="landing-security-label">✓ Key Verification Code</div>
              <div className="landing-security-sub">Compare safety codes across peers</div>
            </div>
            <div className="landing-security-item">
              <div className="landing-security-label">✓ Ephemeral 3-Min Codes</div>
              <div className="landing-security-sub">Sessions auto-expire and clean up</div>
            </div>
            <div className="landing-security-item">
              <div className="landing-security-label">✓ STUN + TURN Ready</div>
              <div className="landing-security-sub">Works across mobile and strict NATs</div>
            </div>
          </div>
        </div>
      </section>

      {/* CTA */}
      <section id="contact" className="landing-section">
        <div className="landing-cta-inner">
          <h2 className="landing-section-title">Ready to Transfer Securely?</h2>
          <p className="landing-cta-text">
            Start now – no sign up required. Choose to send or receive an encrypted file.
          </p>
          <div className="landing-hero-cta-row">
            <button className="landing-hero-cta-primary" onClick={onGoSender}>
              Send Files Now
            </button>
            <button className="landing-hero-cta-secondary" onClick={onGoReceiver}>
              Receive Files
            </button>
          </div>
        </div>
      </section>

      {/* Footer */}
      <footer className="landing-footer">
        <p>© {new Date().getFullYear()} CipherDrop. Peer-to-peer encrypted file transfer.</p>
      </footer>
    </div>
  );
}
