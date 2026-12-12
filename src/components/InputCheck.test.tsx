import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { InputCheck, inputAdvice } from "./InputCheck";

it("uses the loudest playing peak and excludes the initial room measurement", () => {
  vi.useFakeTimers();
  try {
    const { rerender } = render(<InputCheck peak={0.01} rms={0.001} />);
    fireEvent.click(screen.getByRole("button", { name: /Probar micrófono/ }));
    for (let i = 1; i < 7; i++) rerender(<InputCheck peak={i * 0.001} rms={0.001} />);
    act(() => vi.advanceTimersByTime(2000));
    expect(screen.getByRole("status")).toHaveTextContent("Toca ahora");
    rerender(<InputCheck peak={0.25} rms={0.1} />);
    rerender(<InputCheck peak={0.1} rms={0.05} />);
    act(() => vi.advanceTimersByTime(5000));
    expect(screen.getByRole("status")).toHaveTextContent("Pico -12.0 dBFS · Fondo ≈ -60 dBFS. Buen margen");
  } finally {
    vi.useRealTimers();
  }
});

it("distinguishes silence, clipping and a loud room", () => {
  const advice = (peak: number) => inputAdvice({ peak, noisePower: 0.01, frames: 10 });
  expect(advice(0)).toContain("Sin señal");
  expect(advice(0.99)).toContain("saturación");
  expect(advice(0.2)).toContain("Poca separación");
});
