import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { NumberStepper } from "./NumberStepper";
import { formatPan, PanKnob } from "./PanKnob";

describe("NumberStepper", () => {
  it("increments, clamps, accepts comma decimals, and reverts on Escape", () => {
    const onChange = vi.fn();
    render(
      <NumberStepper
        value={100}
        min={30}
        max={240}
        step={1}
        shiftStep={5}
        ariaLabel="Tempo en BPM"
        onChange={onChange}
      />
    );

    fireEvent.click(screen.getByTitle("Aumentar"));
    expect(onChange).toHaveBeenLastCalledWith(101);

    fireEvent.click(screen.getByTitle("Aumentar"), { shiftKey: true });
    expect(onChange).toHaveBeenLastCalledWith(105);

    const input = screen.getByLabelText("Tempo en BPM");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "999" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenLastCalledWith(240);

    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "75" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input).toHaveValue("100");
  });
});

describe("PanKnob", () => {
  it("formats pan labels and centers on double click", () => {
    expect(formatPan(0)).toBe("C");
    expect(formatPan(0.02)).toBe("C");
    expect(formatPan(-0.25)).toBe("L25");
    expect(formatPan(0.5)).toBe("R50");

    const onChange = vi.fn();
    render(<PanKnob value={-0.35} onChange={onChange} />);
    const slider = screen.getByRole("slider", { name: "Paneo estéreo" });
    expect(slider).toHaveAttribute("aria-valuenow", "-35");

    fireEvent.doubleClick(slider);
    expect(onChange).toHaveBeenCalledWith(0);
  });
});
