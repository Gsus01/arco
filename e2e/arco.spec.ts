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
    await page.keyboard.press("2");
    const second = page.getByTestId("track-row").nth(1);
    await second.getByRole("button", { name: "Grabar toma" }).click();
    await expect(second.getByTestId("track-record-btn")).toHaveAttribute("aria-pressed", "true");
  });

  test("keeps project actions accessible at minimum desktop width and 125% scale", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 600 });
    await page.goto("/");
    await expect(page.getByTestId("studio-lcd")).toBeVisible();
    for (let step = 0; step < 5; step++) await page.keyboard.press("Control+=");
    await expect(page.getByRole("button", { name: "125%" })).toBeVisible();
    await page.getByTestId("btn-export").click();
    await expect(page.getByTestId("export-modal")).toBeVisible();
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
  test("continues the timeline grid, playhead, and sidebar below the tracks", async ({
    page,
  }) => {
    await page.goto("/?scenario=empty");
    const tracks = page.getByTestId("track-row");
    for (let remaining = 3; remaining >= 1; remaining--) {
      await tracks.last().getByTestId("track-more-btn").click();
      await page.getByRole("button", { name: "Eliminar pista" }).click();
      await expect(tracks).toHaveCount(remaining);
    }

    await page.getByTitle("Acercar pistas").click();
    const scroll = page.locator(".arrangement-scroll");
    await expect.poll(() => scroll.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);

    const backdrop = page.locator(".arrangement-backdrop");
    const sidebar = page.locator(".add-track-sidebar");
    const scrollBox = (await scroll.boundingBox())!;
    const sidebarBox = (await sidebar.boundingBox())!;
    const laneBox = (await backdrop.boundingBox())!;
    const viewportBottom = await scroll.evaluate(
      (el) => el.getBoundingClientRect().top + el.clientHeight
    );
    expect(sidebarBox.x).toBeCloseTo(scrollBox.x, 0);
    expect(sidebarBox.y + sidebarBox.height).toBeCloseTo(viewportBottom, 0);
    expect(laneBox.y + laneBox.height).toBeCloseTo(viewportBottom, 0);

    const lcdTime = page.getByTestId("lcd-time");
    await expect(lcdTime).toHaveText("00:00.0");
    await page.mouse.click(laneBox.x + laneBox.width / 2, viewportBottom - 5);
    await expect(lcdTime).toHaveText("00:08.0");

    const trackCanvas = tracks.first().locator("canvas.waveform-canvas");
    const scanline = (canvas: HTMLCanvasElement, fromBottom: boolean) =>
      Array.from(canvas.getContext("2d")!.getImageData(
        0, fromBottom ? canvas.height - 2 : 1, canvas.width, 1
      ).data)
        .filter((_, channel) => channel % 4 === 0);
    const head = page.locator(".arrangement-area > .playhead");
    const cap = page.locator(".timeline-ruler-wrap > .playhead");
    const headBox = (await head.boundingBox())!;
    expect(Math.abs(headBox.x - (laneBox.x + laneBox.width / 2))).toBeLessThanOrEqual(1);
    expect(headBox.y + headBox.height).toBeCloseTo(viewportBottom, 0);
    expect((await cap.boundingBox())!.x).toBeCloseTo(headBox.x, 0);
    const trackPixels = await trackCanvas.evaluate(scanline, true);
    expect(new Set(trackPixels).size).toBeGreaterThanOrEqual(4);
    for (const fromBottom of [false, true]) {
      await expect.poll(async () => {
        const pixels = await backdrop.evaluate(scanline, fromBottom);
        return pixels.length === trackPixels.length &&
          pixels.every((pixel, x) => Math.abs(pixel - trackPixels[x]) <= 1);
      }).toBe(true);
    }
  });

  test("follows playback when zoomed and allows manual scrolling", async ({ page }) => {
    await page.goto("/");
    const scroll = page.locator(".arrangement-scroll");
    const position = () => scroll.evaluate((el) => el.scrollLeft);
    await page.getByTitle("Acercar pistas").click();
    await expect.poll(position).toBeGreaterThan(0);
    const follow = page.getByRole("button", { name: "Seguir cabezal" });
    await follow.click();
    await page.getByTestId("transport-play").click();
    await expect(page.getByTestId("lcd-time")).not.toHaveText("00:00.0");
    expect(await position()).toBeGreaterThan(0);
    await follow.click();
    await expect.poll(position).toBe(0);
  });

  test("protects a live take from shortcuts in panels and repeated keys", async ({ page }) => {
    await page.goto("/?scenario=recording");
    const hud = page.getByTestId("rec-hud");
    await expect(hud).toContainText("GRABANDO");
    await page.getByTestId("shortcuts-btn").click();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("shortcuts-modal")).toBeHidden();
    await expect(hud.getByText("Descartar", { exact: true })).toBeVisible();
    await page.keyboard.down("Escape");
    await page.keyboard.down("Escape");
    await page.keyboard.up("Escape");
    await expect(hud).toContainText("Confirmar descarte");
    await page.keyboard.press("Escape");
    await expect(hud).toBeHidden();
    await expect(page.getByText("Toma descartada.")).toBeVisible();
  });

  test("keeps DAW shortcuts out of the library and supports keyboard panning", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Proyectos", exact: true }).click();
    await page.keyboard.press("n");
    await page.keyboard.press("r");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Proyectos" })).toBeHidden();
    await expect(page.getByTestId("track-count")).toHaveText("4 pistas");
    await expect(page.getByTestId("rec-hud")).toBeHidden();
    const pan = page.getByRole("slider", { name: "Paneo estéreo" }).first();
    await pan.press("ArrowRight");
    await expect(pan).toHaveAttribute("aria-valuenow", "-20");
    await pan.press("0");
    await expect(pan).toHaveAttribute("aria-valuenow", "0");
    await expect(page.getByTestId("lcd-time")).toHaveText("00:00.0");
  });

  test("confirms deletion of the specific take and supports cancelling", async ({ page }) => {
    await page.goto("/");
    const row = page.getByTestId("track-row").first();
    const takes = row.getByRole("combobox").locator("option");
    const open = row.getByRole("button", { name: "Opciones de Violín I" });
    await open.click();
    await page.getByRole("button", { name: "Borrar Toma 2" }).click();
    await expect(takes).toHaveCount(2);
    await page.keyboard.press("Escape");
    await expect(open).toBeFocused();
    await open.click();
    await page.getByRole("button", { name: "Borrar Toma 2" }).click();
    await page.getByRole("button", { name: "Confirmar borrado de Toma 2" }).click();
    await expect(takes).toHaveCount(1);
    await expect(row.getByRole("combobox")).toHaveValue("take-1-1");
  });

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
    await expect(page.getByTestId("rec-hud")).toContainText("GRABANDO");

    await page.getByTestId("rec-hud-discard").click();
    await page.getByRole("button", { name: "Confirmar descarte" }).click();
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

  test("compares violin processing and trims the active take without changing global EQ", async ({ page }) => {
    await page.goto("/?scenario=multitrack");
    await page.getByTestId("track-row").first().getByTestId("track-fx-btn").click();
    await page.getByLabel("Perfil de sonido").selectOption({ label: "Violín · Natural" });
    const cutoff = page.getByRole("slider", { name: "Corte grave" });
    await expect(cutoff).toHaveValue("90");
    await page.getByRole("button", { name: /Ajustar entrada/ }).click();
    await expect(page.getByRole("slider", { name: "Entrada", exact: true })).toHaveValue("-10");
    await page.getByRole("button", { name: "Oír A" }).click();
    await expect(cutoff).toHaveValue("0");
    await page.getByRole("button", { name: "Oír B" }).click();
    await expect(cutoff).toHaveValue("90");
    await page.getByTestId("fx-close-btn").click();
    await page.getByTestId("global-fx-btn").click();
    await expect(cutoff).toHaveValue("0");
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

  test("previews only the active take's video and restores focus when closed", async ({ page }) => {
    await page.goto("/?scenario=multitrack");
    const track = page.getByTestId("track-row").first();
    const badge = track.getByTestId("track-video-badge");
    const modal = page.getByTestId("take-video-preview-modal");

    await badge.click();
    await expect(modal.getByRole("heading")).toHaveText("Violín I · Toma 2");
    await expect(modal.getByText("Vista previa simulada")).toBeVisible();
    await expect(modal).toContainText("1280×720");
    await page.keyboard.press("Escape");
    await expect(modal).toHaveCount(0);
    await expect(badge).toBeFocused();

    await badge.click();
    await modal.click({ position: { x: 8, y: 8 } });
    await expect(modal).toHaveCount(0);

    await badge.click();
    await modal.getByRole("button", { name: "Cerrar" }).click();
    await expect(modal).toHaveCount(0);

    await track.getByRole("combobox", { name: "Toma activa de Violín I" }).selectOption("take-1-1");
    await expect(badge).toHaveCount(0);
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

  test("camera toggle shows live preview, records video take, and exports collage & individual MP4s", async ({
    page,
  }) => {
    await page.goto("/?scenario=multitrack");

    // Toggle camera ON -> live PiP preview appears
    const camBtn = page.getByTestId("camera-toggle-btn");
    await camBtn.click();
    await expect(camBtn).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("camera-preview")).toBeVisible();

    // Open camera popover, switch device & toggle mirror
    await page.getByTestId("camera-menu-btn").click();
    await expect(page.getByTestId("camera-popover")).toBeVisible();
    await page.getByTestId("camera-device-select").selectOption("mock-cam-back");
    await page.getByTestId("camera-mirror-switch").click();
    const framingGuide = page.getByRole("switch", { name: "Guía de encuadre" });
    const framingMask = page.getByTestId("camera-framing-mask");
    await expect(framingGuide).not.toBeChecked();
    await expect(framingMask).toHaveCount(0);
    await framingGuide.click();
    await page.getByLabel("Formato").selectOption("4:5");
    await page.getByLabel("Disposición").selectOption("horizontalSplit");
    await expect(framingMask).toBeVisible();
    await expect(framingMask).toHaveCSS("pointer-events", "none");

    // Switch Track 1 to Take 1 (audio-only) -> 3 video tracks; switch back to Take 2 -> 4 video tracks
    const track1Select = page
      .getByTestId("track-row")
      .first()
      .getByTestId("track-take-select");
    await track1Select.selectOption("take-1-1");
    await expect(
      page.getByTestId("track-row").first().getByTestId("track-video-badge")
    ).toHaveCount(0);
    await track1Select.selectOption("take-1-2");
    await expect(
      page.getByTestId("track-row").first().getByTestId("track-video-badge")
    ).toBeVisible();

    // Open Export Modal -> Montaje MP4 tab
    await page.getByTestId("btn-export").click();
    const exportModal = page.getByTestId("export-modal");
    await exportModal.getByTestId("export-tab-collage").click();

    await expect(exportModal.getByTestId("video-collage-preview")).toBeVisible();
    await expect(exportModal.getByTestId("collage-preview-cell")).toHaveCount(4);
    await expect(exportModal.getByTestId("video-collage-preview")).toHaveAttribute("data-aspect-ratio", "4:5");
    await expect(exportModal.getByTestId("layout-preset-horizontalSplit")).toHaveClass(/\bactive\b/);

    // Switch aspect ratio, layout preset, reorder tracks, enable burned labels
    await exportModal.getByTestId("aspect-ratio-16:9").click();
    await expect(exportModal.getByTestId("video-collage-preview")).toHaveAttribute(
      "data-aspect-ratio",
      "16:9"
    );
    await exportModal.getByTestId("layout-preset-verticalStack").click();
    await exportModal.getByTestId("collage-move-down").first().click();
    await expect(exportModal.getByTestId("collage-burned-label")).toHaveCount(0);
    await exportModal.getByTestId("collage-labels-switch").click();
    await expect(exportModal.getByTestId("collage-burned-label")).toHaveCount(4);

    // Render mock collage MP4
    await exportModal.getByTestId("export-video-collage-btn").click();
    await expect(exportModal.getByTestId("export-done-card")).toContainText("1920×1080");

    // Switch to Pistas individuales tab and export 4 MP4s + master WAV
    await exportModal.getByTestId("export-tab-individual").click();
    await expect(exportModal.getByTestId("individual-video-count")).toHaveText("4 clips MP4");
    await exportModal.getByTestId("individual-audio-silent").click();
    await exportModal.getByTestId("export-video-individual-btn").click();
    await expect(exportModal.getByTestId("export-done-card")).toContainText("5 archivos sincronizados");

    await page.reload();
    await camBtn.click();
    await page.getByTestId("camera-menu-btn").click();
    await expect(framingGuide).toBeChecked();
    await expect(framingMask).toBeVisible();
    await expect(page.getByLabel("Formato")).toHaveValue("16:9");
    await expect(page.getByLabel("Disposición")).toHaveValue("verticalStack");
  });
});
