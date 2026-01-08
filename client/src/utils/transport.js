// Detect QUIC/WebTransport support
export function supportsWebTransport() {
  return typeof WebTransport !== "undefined";
}
