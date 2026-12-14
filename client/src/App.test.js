import "@testing-library/jest-dom";
import { render, screen, fireEvent, act } from "@testing-library/react";
import App from "./App";
import { wakeServer } from "./api/api";

jest.mock("./api/api", () => ({
  API_URL: "http://localhost:5000",
  wakeServer: jest.fn(),
  createSession: jest.fn(),
  checkSession: jest.fn(),
}));

describe("CipherDrop App", () => {
  beforeEach(() => {
    window.history.replaceState({}, "", "/");
    wakeServer.mockResolvedValue({ data: { ok: true } });
  });

  test("renders landing page and navigates to sender and receiver", () => {
    jest.useFakeTimers();
    try {
    render(<App />);
    expect(screen.getByRole("heading", { name: /send files directly/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /send files/i }));
    expect(screen.getByRole("heading", { name: /send files directly/i, hidden: true })).toBeInTheDocument();
    act(() => jest.advanceTimersByTime(1000));
    expect(screen.getByRole("heading", { name: /^send files$/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /back/i }));
    fireEvent.click(screen.getByRole("button", { name: /receive files/i }));
    act(() => jest.advanceTimersByTime(1000));
    expect(screen.getByLabelText(/transfer code/i)).toBeInTheDocument();
    } finally { jest.useRealTimers(); }
  });

  test("opens receiver view pre-filled when ?code=123456 is in URL", () => {
    window.history.replaceState({}, "", "/?code=123456");
    render(<App />);
    const input = screen.getByLabelText(/transfer code/i);
    expect(input.value).toBe("123456");
    expect(document.querySelectorAll(".receiver-digit-pop")).toHaveLength(6);
    fireEvent.change(input, { target: { value: "12345" } });
    expect(document.querySelectorAll(".receiver-digit-pop")).toHaveLength(5);
    expect(screen.getByRole("button", { name: /receive file/i })).toBeDisabled();
    fireEvent.change(input, { target: { value: "123459" } });
    expect(document.querySelectorAll(".receiver-digit-pop")).toHaveLength(6);
    expect(screen.getByRole("button", { name: /receive file/i })).toBeEnabled();
  });
});
