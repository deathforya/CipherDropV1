import "@testing-library/jest-dom";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import io from "socket.io-client";
import Sender from "./Sender";

jest.mock("socket.io-client", () => ({ __esModule: true, default: jest.fn() }));
jest.mock("../api/api", () => ({
  API_URL: "",
  createSession: async () => ({ data: { code: "123456" } }),
}));
jest.mock("../utils/crypto", () => ({
  generateECDHKeyPair: async () => ({ keyPair: { privateKey: {} }, publicJwk: {} }),
  deriveAESKey: async () => ({}),
  deriveSafetyCode: async () => "ABCD-EF12",
}));
jest.mock("../utils/cryptoWorkerPool", () => ({
  createCryptoWorkerPool: async () => ({ terminate: jest.fn() }),
}));

test("tries host candidates, retries with STUN, and requests Metered only for the final offer", async () => {
  const originalPeerConnection = global.RTCPeerConnection;
  const peers = [];
  global.RTCPeerConnection = class {
    constructor(config) {
      this.config = config;
      peers.push(this);
    }
    createDataChannel() { return { close: jest.fn() }; }
    async createOffer() { return { type: "offer", sdp: "test" }; }
    async setLocalDescription(description) {
      this.localDescription = description;
      this.onicecandidate({ candidate: { candidate: "test" } });
    }
    close() {}
  };

  const handlers = {};
  const requestRelay = jest.fn(async () => ({
    iceServers: [{ urls: ["turns:example.invalid:443"], username: "peer", credential: "credential" }],
  }));
  const socket = {
    connected: true,
    on: (event, handler) => { handlers[event] = handler; },
    io: { on: jest.fn() },
    emit: jest.fn(),
    disconnect: jest.fn(),
    timeout: () => ({ emitWithAck: requestRelay }),
  };
  io.mockReturnValue(socket);
  const { unmount } = render(<Sender onBack={() => {}} />);

  const signals = () => socket.emit.mock.calls
    .filter(([event]) => event === "signal")
    .map(([, { payload }]) => payload);

  try {
    fireEvent.change(screen.getByLabelText(/choose a file/i), {
      target: { files: [new File(["test file"], "test.txt")] },
    });
    fireEvent.click(screen.getByRole("button", { name: /create transfer code/i }));
    await waitFor(() => expect(socket.emit).toHaveBeenCalledWith("join-session", {
      code: "123456",
      role: "sender",
    }));
    await act(async () => {
      await handlers["session-ready"]();
      await handlers["public-key"]({});
    });
    expect(peers[0].config.iceServers).toEqual([]);
    expect(signals().slice(0, 2).map(({ type }) => type)).toEqual(["offer", "ice"]);

    for (const attempt of [2, 3, 4]) {
      expect(requestRelay).not.toHaveBeenCalled();
      await act(async () => {
        peers[attempt - 2].connectionState = "failed";
        peers[attempt - 2].onconnectionstatechange();
      });
      expect(signals().filter(({ type }) => type === "offer").at(-1).attempt).toBe(attempt);
    }

    for (const peer of peers.slice(1, 3)) {
      expect(peer.config.iceServers.length).toBeGreaterThan(0);
      expect(peer.config.iceServers.every(({ urls }) => urls.startsWith("stun:"))).toBe(true);
    }
    expect(requestRelay).toHaveBeenCalledTimes(1);
    expect(requestRelay).toHaveBeenCalledWith("metered-ice-servers", "123456");
    expect(peers[3].config.iceServers.some(({ urls }) => [].concat(urls).some(
      (url) => url.startsWith("turns:")
    ))).toBe(true);
  } finally {
    unmount();
    global.RTCPeerConnection = originalPeerConnection;
  }
});

test("adds multiple selections, removes individual files and accepts re-selection", () => {
  render(<Sender onBack={() => {}} />);
  const input = screen.getByLabelText(/choose a file/i);
  const a = new File(["a"], "a.txt");
  const b = new File(["bb"], "b.txt");
  const c = new File(["ccc"], "c.txt");
  expect(input).toHaveAttribute("multiple");
  fireEvent.change(input, { target: { files: [a, b] } });
  fireEvent.change(input, { target: { files: [c, a] } });
  expect(screen.getByText("a.txt")).toBeInTheDocument();
  expect(screen.getByText("b.txt")).toBeInTheDocument();
  expect(screen.getByText("c.txt")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Remove a.txt" }));
  expect(screen.queryByText("a.txt")).not.toBeInTheDocument();
  fireEvent.change(input, { target: { files: [a] } });
  expect(screen.getByText("a.txt")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Remove a.txt" }));
  fireEvent.click(screen.getByRole("button", { name: "Remove b.txt" }));
  fireEvent.click(screen.getByRole("button", { name: "Remove c.txt" }));
  expect(screen.queryByRole("button", { name: /create transfer code/i })).not.toBeInTheDocument();
});
