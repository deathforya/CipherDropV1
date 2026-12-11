import Brand from "./Brand";

export default function LandingPage({ onGoSender, onGoReceiver }) {
  return (
    <div className="app-shell landing">
      <header className="app-nav">
        <Brand />
      </header>

      <main className="landing-main">
        <div className="landing-intro">
          <h1>Send files <em>directly.</em></h1>
          <p>Share encrypted files from one device to another.</p>

          <div className="landing-actions">
            <button type="button" className="button button-primary" onClick={onGoSender}>
              Send a file <span aria-hidden="true">↗</span>
            </button>
            <button type="button" className="button button-outline" onClick={onGoReceiver}>
              Receive a file <span aria-hidden="true">↓</span>
            </button>
          </div>
        </div>

        <figure className="connection-graphic" aria-label="Direct device-to-device transfer">
          <div className="connection-orbit" aria-hidden="true" />
          <div className="connection-path" aria-hidden="true">
            <i /><i /><i />
          </div>
          <div className="connection-device connection-device-start" aria-hidden="true">
            <span />
          </div>
          <div className="connection-device connection-device-end" aria-hidden="true">
            <span />
          </div>
          <div className="connection-label connection-label-start" aria-hidden="true">Sender</div>
          <div className="connection-label connection-label-end" aria-hidden="true">Receiver</div>
        </figure>
      </main>
    </div>
  );
}
