import { expect, test } from "./fixtures";

test.describe("URL scenarios", () => {
  test("loads rich multitrack scenario by default without errors", async ({
    page,
  }) => {
    await page.goto("/");

    await expect(page.getByTestId("project-name-input")).toHaveValue(
      "Cuarteto en Re menor"
    );
    await expect(page.getByTestId("track-count")).toHaveText("4 pistas");
    await expect(page.getByTestId("track-row")).toHaveCount(4);
    await expect(page.getByTestId("fx-inspector")).toBeHidden();
  });

  test("loads empty scenario with 4 blank tracks", async ({ page }) => {
    await page.goto("/?scenario=empty");

    await expect(page.getByTestId("project-name-input")).toHaveValue(
      "Nuevo proyecto"
    );
    await expect(page.getByTestId("track-row")).toHaveCount(4);
    await expect(page.getByText("Sin tomas")).toHaveCount(4);
  });

  test("loads recording scenario with live HUD and saves take", async ({
    page,
  }) => {
    await page.goto("/?scenario=recording");

    const hud = page.getByTestId("rec-hud");
    await expect(hud).toBeVisible();
    await expect(hud).toContainText("GRABANDO");

    const track1TakeSelect = page
      .getByTestId("track-row")
      .first()
      .getByTestId("track-take-select");
    const initialTakeCount = await track1TakeSelect.locator("option").count();

    await page.getByTestId("rec-hud-save").click();
    await expect(hud).toBeHidden();
    await expect(track1TakeSelect.locator("option")).toHaveCount(
      initialTakeCount + 1
    );
  });

  test("loads fx-open (docked) and fx-floating scenarios reproducibly", async ({
    page,
  }) => {
    await page.goto("/?scenario=fx-open");
    const inspector = page.getByTestId("fx-inspector");
    await expect(inspector).toBeVisible();
    await expect(inspector).toHaveAttribute("data-mode", "docked");
    await expect(page.getByTestId("fx-inspector-title")).toHaveText(
      "FX · Global"
    );

    await page.goto("/?scenario=fx-floating");
    await expect(inspector).toBeVisible();
    await expect(inspector).toHaveAttribute("data-mode", "floating");
  });
});

test.describe("Core DAW interactions", () => {
  test("transport play, stop, rewind, and tempo adjustment work", async ({
    page,
  }) => {
    await page.goto("/?scenario=multitrack");

    const lcdTime = page.getByTestId("lcd-time");
    await expect(lcdTime).toHaveText("00:00.0");

    const playBtn = page.getByTestId("transport-play");
    await playBtn.click();
    await expect(playBtn).toHaveAttribute("aria-pressed", "true");
    await expect(lcdTime).not.toHaveText("00:00.0");

    await page.getByTestId("transport-stop").click();
    await expect(playBtn).toHaveAttribute("aria-pressed", "false");

    await page.getByTestId("transport-rewind").click();
    await expect(lcdTime).toHaveText("00:00.0");

    // Open metronome popover and update BPM
    await page.getByTestId("metronome-menu-btn").click();
    await expect(page.getByTestId("metronome-popover")).toBeVisible();
    const bpmInput = page.getByLabel("Tempo en BPM");
    await bpmInput.fill("112");
    await bpmInput.press("Enter");
    await expect(page.getByTestId("lcd-bpm")).toHaveText("112");
  });

  test("recording can be started and discarded without adding a take", async ({
    page,
  }) => {
    await page.goto("/?scenario=multitrack");

    const track1Select = page
      .getByTestId("track-row")
      .first()
      .getByTestId("track-take-select");
    const countBefore = await track1Select.locator("option").count();

    await page.getByTestId("transport-record").click();
    await expect(page.getByTestId("rec-hud")).toBeVisible();

    await page.getByTestId("rec-hud-discard").click();
    await expect(page.getByTestId("rec-hud")).toBeHidden();
    await expect(track1Select.locator("option")).toHaveCount(countBefore);
  });

  test("tracks support add, mute, solo, and take switching", async ({ page }) => {
    await page.goto("/?scenario=multitrack");

    await page.getByTestId("add-track-btn").click();
    await expect(page.getByTestId("track-count")).toHaveText("5 pistas");
    await expect(page.getByTestId("track-row")).toHaveCount(5);

    const firstTrack = page.getByTestId("track-row").first();
    const muteBtn = firstTrack.getByTestId("track-mute-btn");
    const soloBtn = firstTrack.getByTestId("track-solo-btn");

    await muteBtn.click();
    await expect(muteBtn).toHaveAttribute("aria-pressed", "true");

    await soloBtn.click();
    await expect(soloBtn).toHaveAttribute("aria-pressed", "true");

    const takeSelect = firstTrack.getByTestId("track-take-select");
    await takeSelect.selectOption("take-1-1");
    await expect(takeSelect).toHaveValue("take-1-1");
  });

  test("FX inspector forks per-track custom FX and resets back to global", async ({
    page,
  }) => {
    await page.goto("/?scenario=multitrack");

    const firstTrack = page.getByTestId("track-row").first();
    const trackFxBtn = firstTrack.getByTestId("track-fx-btn");
    await expect(trackFxBtn).toHaveAttribute("data-fx-state", "global");

    await trackFxBtn.click();
    const inspector = page.getByTestId("fx-inspector");
    await expect(inspector).toBeVisible();
    await expect(page.getByTestId("fx-inspector-title")).toHaveText(
      "FX · Violín I"
    );

    // Click Reverb preset "Auditorio" to fork track FX into custom mode
    await page
      .getByTestId("fx-card-reverb")
      .getByRole("button", { name: "Auditorio" })
      .click();
    await expect(trackFxBtn).toHaveAttribute("data-fx-state", "custom");
    await expect(page.getByTestId("fx-reset-track-btn")).toBeVisible();

    await page.getByTestId("fx-reset-track-btn").click();
    await expect(trackFxBtn).toHaveAttribute("data-fx-state", "global");
    await expect(page.getByTestId("fx-reset-track-btn")).toBeHidden();
  });

  test("export modal runs mock WAV mixdown and calibration applies latency", async ({
    page,
  }) => {
    await page.goto("/?scenario=multitrack");

    await page.getByTestId("btn-export").click();
    const exportModal = page.getByRole("dialog", { name: "Exportar mezcla" });
    await expect(exportModal).toBeVisible();

    await page.getByTestId("export-submit-btn").click();
    await expect(page.getByTestId("export-done-card")).toBeVisible();
    await expect(page.getByTestId("export-done-card")).toContainText("-1.0 dBFS");
    await exportModal.getByText("Cerrar", { exact: true }).click();
    await expect(exportModal).toBeHidden();

    // Audio popover -> Latency calibration flow
    await page.getByTestId("audio-config-btn").click();
    await expect(page.getByTestId("audio-popover")).toBeVisible();
    await page.getByRole("button", { name: /Calibrar latencia/i }).click();

    const calModal = page.getByRole("dialog", {
      name: "Calibración de latencia",
    });
    await expect(calModal).toBeVisible();
    await page.getByTestId("calibration-run-btn").click();
    await expect(page.getByTestId("calibration-apply-btn")).toBeVisible();
    await page.getByTestId("calibration-apply-btn").click();
    await expect(calModal).toBeHidden();
  });
});
