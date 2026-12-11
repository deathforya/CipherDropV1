import { splitIceServers, DEFAULT_STUN_SERVERS } from "./webrtc";

describe("webrtc ICE configuration", () => {
  test("splitIceServers separates STUN-only servers from TURN fallback servers", () => {
    const mixed = [
      { urls: "stun:stun.cloudflare.com:3478" },
      {
        urls: [
          "stun:stun.l.google.com:19302",
          "turn:turn.cloudflare.com:3478?transport=udp",
          "turns:turn.cloudflare.com:5349?transport=tcp",
        ],
        username: "u1",
        credential: "p1",
      },
    ];

    const { stunOnlyServers, allIceServers, hasTurn } = splitIceServers(mixed);

    expect(hasTurn).toBe(true);
    expect(stunOnlyServers).toEqual([
      { urls: "stun:stun.cloudflare.com:3478" },
      { urls: "stun:stun.l.google.com:19302" },
    ]);
    expect(allIceServers).toHaveLength(3);
    expect(allIceServers[2]).toEqual({
      urls: [
        "turn:turn.cloudflare.com:3478?transport=udp",
        "turns:turn.cloudflare.com:5349?transport=tcp",
      ],
      username: "u1",
      credential: "p1",
    });
  });

  test("splitIceServers falls back to DEFAULT_STUN_SERVERS when empty", () => {
    const { stunOnlyServers, allIceServers, hasTurn } = splitIceServers([]);
    expect(hasTurn).toBe(false);
    expect(stunOnlyServers).toEqual(DEFAULT_STUN_SERVERS);
    expect(allIceServers).toEqual(DEFAULT_STUN_SERVERS);
  });
});
