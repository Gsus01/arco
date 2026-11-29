import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import App from "./App";

describe("App integration (mock backend)", () => {
  it("boots with multitrack demo, adds a track, and toggles Global FX", async () => {
    render(<App />);

    expect(await screen.findByTestId("project-name-input")).toHaveValue(
      "Cuarteto en Re menor"
    );
    expect(screen.getByTestId("track-count")).toHaveTextContent("4 pistas");

    fireEvent.click(screen.getByTestId("add-track-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("track-count")).toHaveTextContent("5 pistas");
    });

    fireEvent.click(screen.getByTestId("global-fx-btn"));
    expect(screen.getByTestId("fx-inspector")).toBeInTheDocument();
    expect(screen.getByTestId("fx-inspector-title")).toHaveTextContent(
      "FX · Global"
    );

    fireEvent.click(screen.getByTestId("fx-close-btn"));
    expect(screen.queryByTestId("fx-inspector")).not.toBeInTheDocument();
  });
});
