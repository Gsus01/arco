import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

// Runs on the Android-UA projects of playwright.config.ts (phone portrait, phone
// landscape and tablet), so the app takes its mobile capabilities path.

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => ({
    doc: document.documentElement.scrollWidth - window.innerWidth,
    body: document.body.scrollWidth - window.innerWidth,
  }));
  expect(overflow.doc).toBeLessThanOrEqual(0);
  expect(overflow.body).toBeLessThanOrEqual(0);
}

test.describe("Mobile / tablet touch layout", () => {
  test("renders the workspace without horizontal overflow and with a bottom thumb transport", async ({
    page,
  }) => {
    await page.goto("/?scenario=multitrack");
    await expect(page.getByTestId("track-row")).toHaveCount(4);
    await expectNoHorizontalOverflow(page);

    const viewport = page.viewportSize()!;
    const transportButtons = ["transport-rewind", "transport-stop", "transport-play", "transport-record"];
    for (const id of transportButtons) {
      const box = (await page.getByTestId(id).boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      // Thumb zone: the transport lives in the bottom bar.
      expect(box.y + box.height).toBeGreaterThan(viewport.height * 0.75);
    }

    for (const id of ["track-record-btn", "track-mute-btn", "track-solo-btn"]) {
      const box = (await page.getByTestId(id).first().boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }

    // Desktop-only affordances are replaced on Android.
    await expect(page.getByTestId("shortcuts-btn")).toHaveCount(0);
    await expect(page.getByTestId("btn-new-project")).toHaveCount(0);
    await expect(page.getByTestId("btn-projects")).toBeVisible();
  });

  test("keeps track secondaries in a bottom sheet on compact phone headers", async ({
    page,
  }) => {
    test.skip((page.viewportSize()?.width ?? 0) > 640, "compact headers are phone-portrait only");
    await page.goto("/?scenario=multitrack");

    const firstRow = page.getByTestId("track-row").first();
    await expect(firstRow.getByTestId("track-gain-slider")).toHaveCount(0);
    const fx = firstRow.getByRole("button", { name: "Abrir FX de Violín I" });
    await fx.tap();
    await expect(page.getByTestId("fx-inspector-title")).toHaveText("FX · Violín I");
    await page.getByRole("button", { name: "Desactivar FX de Violín I" }).tap();
    await page.getByTestId("fx-close-btn").tap();
    await expect(fx).toHaveAttribute("data-fx-state", "off");

    await firstRow.getByTestId("track-more-btn").click();
    const sheet = page.getByTestId("track-popover");
    await expect(sheet).toBeVisible();
    await expect(sheet.getByTestId("track-gain-slider")).toBeVisible();
    await expect(sheet.getByTestId("track-take-select")).toBeVisible();
    await expect(sheet.getByRole("slider", { name: "Paneo estéreo" })).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test("opens take video with touch-sized controls", async ({ page }) => {
    await page.goto("/?scenario=multitrack");
    const firstRow = page.getByTestId("track-row").first();
    let open = firstRow.getByTestId("track-video-badge");
    if (page.viewportSize()!.width <= 640) {
      await firstRow.getByTestId("track-more-btn").tap();
      open = page.getByRole("button", { name: "Ver vídeo", exact: true });
    }
    const openBox = (await open.boundingBox())!;
    expect(openBox.width).toBeGreaterThanOrEqual(44);
    expect(openBox.height).toBeGreaterThanOrEqual(44);
    await open.tap();

    const modal = page.getByRole("dialog", { name: "Violín I · Toma 2" });
    await expect(modal).toBeVisible();
    await expectNoHorizontalOverflow(page);
    const close = modal.getByRole("button", { name: "Cerrar" });
    const closeBox = (await close.boundingBox())!;
    expect(closeBox.width).toBeGreaterThanOrEqual(44);
    expect(closeBox.height).toBeGreaterThanOrEqual(44);
    await close.tap();
    await expect(modal).toHaveCount(0);
  });

  test("shows FX as a bottom sheet with module tabs", async ({ page }) => {
    await page.goto("/?scenario=multitrack");
    await page.getByTestId("global-fx-btn").click();

    const inspector = page.getByTestId("fx-inspector");
    await expect(inspector).toHaveAttribute("data-mode", "sheet");
    await expect(page.getByRole("tab")).toHaveText(["EQ", "Compresor", "Reverb", "Ruido"]);
    await inspector.getByRole("button", { name: "Escuchar mezcla" }).click();
    await expect(inspector.getByRole("button", { name: "Pausar mezcla" })).toBeVisible();
    await page.getByLabel("Perfil de sonido").selectOption({ label: "Violín · Micro estridente" });
    await expect(page.getByRole("slider", { name: "Zona" })).toHaveValue("4000");
    await page.getByRole("button", { name: "Oír A" }).click();
    await expect(page.getByRole("slider", { name: "Zona" })).toHaveValue("3600");
    await page.getByRole("tab", { name: "Reverb" }).click();
    await expect(page.getByTestId("fx-card-reverb")).toBeVisible();

    await page.getByRole("tab", { name: "EQ" }).click();
    await expect(page.getByTestId("fx-card-eq")).toBeVisible();
    await expect(page.getByTestId("fx-card-reverb")).toHaveCount(0);

    await inspector.getByRole("button", { name: "Pausar mezcla" }).click();
    await inspector.getByRole("button", { name: "Volver al inicio" }).click();
    const sheetBox = (await inspector.boundingBox())!;
    expect(sheetBox.y + sheetBox.height).toBeGreaterThan(page.viewportSize()!.height - 2);
    await expectNoHorizontalOverflow(page);

    await page.getByTestId("fx-close-btn").click();
    await expect(inspector).toHaveCount(0);
  });

  test("manages projects from the in-app library", async ({ page }) => {
    await page.goto("/?scenario=multitrack");
    await page.getByTestId("btn-projects").click();

    const modal = page.getByTestId("project-manager-modal");
    await expect(modal).toBeVisible();
    await expect(modal.getByTestId("project-entry")).toHaveCount(3);

    // Delete needs a confirming second tap and never targets the open project.
    const escalas = modal.getByTestId("project-entry").filter({ hasText: "Escalas diarias" });
    await escalas.getByTestId("project-delete-btn").click();
    await escalas.getByRole("button", { name: /Confirmar borrado/ }).click();
    await expect(modal.getByTestId("project-entry")).toHaveCount(2);
    const current = modal.getByTestId("project-entry").filter({ hasText: "Abierto" });
    await expect(current.getByTestId("project-delete-btn")).toBeDisabled();

    await modal.getByTestId("project-create-input").fill("Ensayo de cuarteto");
    await modal.getByTestId("project-create-btn").click();
    await expect(modal).toHaveCount(0);
    await expect(page.getByTestId("project-name-input")).toHaveValue("Ensayo de cuarteto");
    await expect(page.getByTestId("track-row")).toHaveCount(4);

    await page.getByTestId("btn-projects").click();
    const duo = modal.getByTestId("project-entry").filter({ hasText: "Dúo Bach" });
    await duo.getByTestId("project-open-btn").click();
    await expect(page.getByTestId("project-name-input")).toHaveValue("Dúo Bach");
  });

  test("exports the mix for sharing instead of revealing it in a file explorer", async ({
    page,
  }) => {
    await page.goto("/?scenario=multitrack");
    await page.getByTestId("btn-export").click();
    const modal = page.getByTestId("export-modal");
    await modal.getByTestId("export-submit-btn").click();

    await expect(modal.getByTestId("export-done-card")).toContainText("cache/exports");
    await expect(modal.getByTestId("export-share-btn")).toBeVisible();
    await modal.getByTestId("export-save-downloads-btn").click();
    await expect(modal.getByTestId("export-done-card")).toContainText("Descargas/Arco/");
    await expect(modal.getByRole("button", { name: "Mostrar archivo" })).toHaveCount(0);
  });

  test("supports camera preview and MP4 video exports on mobile without overflow", async ({
    page,
  }) => {
    await page.goto("/?scenario=multitrack");
    await page.getByTestId("camera-toggle-btn").click();
    await expect(page.getByTestId("camera-preview")).toBeVisible();
    await page.getByTestId("camera-menu-btn").click();
    await page.getByRole("switch", { name: "Guía de encuadre" }).tap();
    await page.getByLabel("Formato").selectOption("4:5");
    await expect(page.getByTestId("camera-framing-mask")).toBeVisible();
    await expectNoHorizontalOverflow(page);

    await page.getByTestId("btn-export").click();
    const modal = page.getByTestId("export-modal");
    await modal.getByTestId("export-tab-collage").click();
    await expect(modal.getByTestId("video-collage-preview")).toBeVisible();
    await modal.getByTestId("export-video-collage-btn").click();
    await expect(modal.getByTestId("export-done-card")).toContainText("cache/exports");
    await modal.getByTestId("export-save-downloads-btn").click();
    await expect(modal.getByTestId("export-done-card")).toContainText("Descargas/Arco/");
    await expect(modal.getByTestId("export-share-btn")).toBeVisible();

    await modal.getByTestId("export-tab-individual").click();
    await modal.getByTestId("export-video-individual-btn").click();
    await expect(modal.getByTestId("export-done-card")).toContainText("5 archivos sincronizados");
    await modal.getByTestId("export-save-downloads-btn").click();
    await expect(modal.getByTestId("export-done-card")).toContainText("Descargas/Arco/cuarteto_en_re_menor/");
    await expectNoHorizontalOverflow(page);
  });
});
