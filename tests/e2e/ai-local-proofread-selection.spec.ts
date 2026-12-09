import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

for (const width of [390, 1440]) {
  test(`local proofreading selects changes without saving or contacting a provider at ${width}px`, async ({ browser }) => {
    const { page, close } = await signIn(browser, "admin@akhbar.tv", {
      viewport: { width, height: 900 }, serviceWorkers: "block",
    });
    const id = 'ais09-local-selection-' + width;
    const source = '<p>وصل أحمد الى المكان في ١٢:٣٠، ثم اكد الخبر.</p><blockquote>«الى البيان»</blockquote><p>&quot;الى <strong>النص</strong>&quot; و‘الى التقرير’</p>';
    const blockedRequests: string[] = [];
    try {
      const me = (await (await page.request.get("/api/v1/auth/me")).json()).user;
      const saved = await page.request.post("/api/v1/data/sync", { headers: { "X-NRCS-Client": "web" }, data: { ops: [
        { c: "news", id, op: "upsert", d: {
          id, status: "DRAFT", authorId: me.id, title: "مسودة تدقيق محلي " + width,
          shortTitle: "تغطية ميدانية", summary: "الملخص كما هو", content: source,
          updatedAt: "2026-12-08T18:25:00.000Z",
        } },
      ] } });
      expect((await saved.json()).results[0].ok).toBe(true);
      await page.route("**/api/v1/ai/status", route =>
        route.fulfill({ json: { defaultProvider: 'openai', providers: [{ id: 'openai', model: 'synthetic-fixture' }] } }));
      await page.route("**/api/v1/ai/copilot", route => {
        blockedRequests.push(route.request().method());
        return route.abort();
      });
      await page.goto("/news/" + id);
      const body = page.getByRole("textbox", { name: "محتوى الخبر", exact: true });
      await expect(body).toContainText("وصل أحمد الى المكان");
      await page.locator("summary").filter({ hasText: "أدوات الخبر" }).click();
      await page.getByRole("button", { name: "المساعد الذكي", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "المساعد التحريري الذكي لغرفة الأخبار" });
      await dialog.getByRole("button", { name: "التدقيق الأسلوبي" }).click();
      await dialog.getByRole("checkbox", { name: "إبقاء المحتوى الحساس على هذا الجهاز" }).check();
      await expect(dialog.getByRole("combobox", { name: "مزوّد الذكاء الاصطناعي" })).toHaveCount(0);
      await expect(dialog.getByRole("textbox", { name: "توجيه تحريري اختياري" })).toHaveCount(0);
      await expect(dialog.getByText("يفحص متن الخبر على هذا الجهاز ولا يرسله إلى مزوّد.")).toBeVisible();
      await dialog.getByRole("button", { name: "فحص النص محليًا" }).click();
      const edits = dialog.getByRole("region", { name: "تصحيحات التدقيق المحلي" });
      const apply = edits.getByRole("button", { name: "تطبيق التصحيحات المحددة" });
      await expect(edits.getByRole("checkbox")).toHaveCount(2);
      await expect(apply).toBeDisabled();
      await edits.getByRole("checkbox", { name: /الى.*إلى/ }).check();
      await expect(edits.getByRole("region", { name: "مقارنة النص قبل وبعد" })).toBeVisible();
      await expect(edits.getByText("التصحيحات المحددة: 1")).toBeVisible();
      await expect(apply).toBeEnabled();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: test.info().outputPath("ais09-" + width + ".png") });
      await apply.click();
      await expect(dialog).toHaveCount(0);
      await expect(body).toContainText("وصل أحمد إلى المكان في ١٢:٣٠، ثم اكد الخبر.");
      await expect(body).toContainText("«الى البيان»");
      await expect(body).toContainText('"الى النص" و‘الى التقرير’');
      const collections = (await (await page.request.get("/api/v1/data")).json()).collections;
      const original = collections.news.find((row: { id: string }) => row.id === id).d;
      expect(original.content).toBe(source);
      expect(original.status).toBe("DRAFT");
      expect(blockedRequests).toEqual([]);
    } finally {
      await close();
    }
  });
}
