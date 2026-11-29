import type { Page } from "@playwright/test";

/** Open a section tab by its stable test id. */
export async function goToSection(page: Page, name: string) {
  await page.getByTestId(`nav-${name}`).click();
}
