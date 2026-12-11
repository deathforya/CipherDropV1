import "@testing-library/jest-dom";
import { render, screen, fireEvent } from "@testing-library/react";
import App from "./App";
import { wakeServer, getIceServers } from "./api/api";

jest.mock("./api/api", () => ({
  API_URL: "http://localhost:5000",
  wakeServer: jest.fn(),
  createSession: jest.fn(),
  checkSession: jest.fn(),
  getIceServers: jest.fn(),
}));

describe("CipherDrop App", () => {
  beforeEach(() => {
    window.history.replaceState({}, "", "/");
    wakeServer.mockResolvedValue({ data: { ok: true } });
    getIceServers.mockResolvedValue({ data: { iceServers: [] } });
  });

  test("renders landing page and navigates to sender and receiver", () => {
    render(<App />);
    expect(screen.getByText(/complete security/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /send files$/i }));
    expect(screen.getByText(/send files securely/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /back/i }));
    fireEvent.click(screen.getAllByRole("button", { name: /receive files/i })[0]);
    expect(screen.getByLabelText(/security code/i)).toBeInTheDocument();
  });

  test("opens receiver view pre-filled when ?code=123456 is in URL", () => {
    window.history.replaceState({}, "", "/?code=123456");
    render(<App />);
    const input = screen.getByLabelText(/security code/i);
    expect(input.value).toBe("123456");
  });
});
