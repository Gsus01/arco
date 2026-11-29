import { test as base, expect } from "@playwright/test";

type ArcoFixtures = {
  failOnBrowserErrors: void;
};

/**
 * Automatically fails any test that produces console errors or uncaught page exceptions.
 */
export const test = base.extend<ArcoFixtures>({
  failOnBrowserErrors: [
    async ({ page }, use, testInfo) => {
      const consoleErrors: string[] = [];
      const pageErrors: string[] = [];

      page.on("console", (msg) => {
        if (msg.type() === "error") {
          consoleErrors.push(msg.text());
        }
      });

      page.on("pageerror", (err) => {
        pageErrors.push(err.message);
      });

      await use();

      const allErrors = [
        ...consoleErrors.map((e) => `[console.error] ${e}`),
        ...pageErrors.map((e) => `[pageerror] ${e}`),
      ];

      if (allErrors.length > 0) {
        testInfo.annotations.push({
          type: "browser-errors",
          description: allErrors.join("\n"),
        });
        expect(
          allErrors,
          `Unexpected browser errors:\n${allErrors.join("\n")}`
        ).toEqual([]);
      }
    },
    { auto: true },
  ],
});

export { expect };
