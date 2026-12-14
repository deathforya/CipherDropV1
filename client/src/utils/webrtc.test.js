import { CONNECTION_ATTEMPTS, createPeerConnection } from "./webrtc";

describe("direct WebRTC connection attempts", () => {
  const originalPeerConnection = global.RTCPeerConnection;

  afterEach(() => {
    global.RTCPeerConnection = originalPeerConnection;
  });

  test("gathers local and STUN candidates in the first connection", () => {
    global.RTCPeerConnection = jest.fn(() => ({}));
    for (const { iceServers } of CONNECTION_ATTEMPTS) {
      createPeerConnection(() => {}, () => {}, iceServers);
    }

    const attempts = global.RTCPeerConnection.mock.calls.map(([config]) => config.iceServers);
    expect(attempts).toHaveLength(1);
    for (const servers of attempts) {
      expect(servers.length).toBeGreaterThan(1);
      expect(servers.every(({ urls }) => urls.startsWith("stun:"))).toBe(true);
    }
  });
});
