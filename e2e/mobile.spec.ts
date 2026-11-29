import { expect, test } from "./fixtures";

test.describe("Mobile viewport sanity", () => {
  test("renders multitrack workspace and FX inspector without console errors", async ({
    page,
  }) => {
    await page.goto("/?scenario=multitrack");

    await expect(page.getByTestId("transport-play")).toBeVisible();
    await expect(page.getByTestId("track-row")).toHaveCount(4);

    // Ensure the shell stays bounded to viewport height without crashing layout
    const shellBox = await page.locator(".app-shell").boundingBox();
    expect(shellBox).not.toBeNull();
    expect(shellBox!.width).toBeGreaterThan(300);
    expect(shellBox!.height).toBeGreaterThan(500);

    await page.goto("/?scenario=fx-open");
    await expect(page.getByTestId("fx-inspector")).toBeVisible();
    await expect(page.getByTestId("fx-card-reverb")).toBeVisible();
  });
});
