import { CONNECTION_ATTEMPTS, createPeerConnection } from "./webrtc";

describe("direct WebRTC connection attempts", () => {
  const originalPeerConnection = global.RTCPeerConnection;

  afterEach(() => {
    global.RTCPeerConnection = originalPeerConnection;
  });

  test("starts with host candidates and adds only STUN servers on retries", () => {
    global.RTCPeerConnection = jest.fn(() => ({}));
    for (const { iceServers } of CONNECTION_ATTEMPTS) {
      createPeerConnection(() => {}, () => {}, iceServers);
    }

    const [local, ...fallbacks] = global.RTCPeerConnection.mock.calls.map(([config]) => config.iceServers);
    expect(local).toEqual([]);
    expect(fallbacks).not.toHaveLength(0);
    for (const servers of fallbacks) {
      expect(servers.length).toBeGreaterThan(1);
      expect(servers.every(({ urls }) => urls.startsWith("stun:"))).toBe(true);
    }
  });
});
