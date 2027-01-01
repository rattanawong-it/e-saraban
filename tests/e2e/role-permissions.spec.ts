import { expect, test, type Page } from "@playwright/test"

import { COMMON, ROLES } from "@/constants/ui"

// บันทึกสิทธิ์สองครั้งติดกันโดยไม่รีโหลดหน้า
//
// เจอบน production 1 ม.ค. 2570: React ล้างฟอร์มหลัง action สำเร็จ ช่องที่เพิ่งติ๊กจึงถูก
// ถอดออกเงียบ ๆ การกดบันทึกครั้งที่สองลบสิทธิ์ที่เพิ่งเพิ่มทั้งหมดโดยขึ้นว่าสำเร็จ

const CODE = "document.update"

test.use({ storageState: "tests/e2e/.auth/state-admin.json" })

async function openExecutive(page: Page) {
  await page.goto("/admin/roles")
  await page.getByRole("button", { name: /EXECUTIVE/ }).click()
  await expect(page.locator(`[name="perm:${CODE}"]`)).toBeVisible()
}

async function save(page: Page) {
  const response = page.waitForResponse((res) => res.request().method() === "POST")
  await page.getByRole("button", { name: ROLES.save }).click()
  await response
  await expect(page.getByRole("button", { name: ROLES.save })).toBeEnabled()
  await expect(
    page.locator("[data-slot='alert']").filter({ hasText: "บันทึกสิทธิ์แล้ว" }),
  ).toBeVisible()
}

test("แก้สิทธิ์แล้วบันทึกสองครั้งติดกัน ค่าที่เลือกต้องไม่หาย", async ({ page }) => {
  const checkbox = page.locator(`[name="perm:${CODE}"]`)
  const scope = page.locator(`[name="scope:${CODE}"]`)

  await openExecutive(page)
  await expect(checkbox).not.toBeChecked()

  try {
    await checkbox.check()
    await scope.selectOption("SUBTREE")
    await save(page)

    await expect(checkbox).toBeChecked()
    await expect(scope).toHaveValue("SUBTREE")

    await scope.selectOption("ORG")
    await save(page)

    await openExecutive(page)
    await expect(checkbox).toBeChecked()
    await expect(scope).toHaveValue("ORG")
  } finally {
    // คืนค่าเดิมเสมอ — ชุดนี้ยิงใส่ฐานของเครื่อง dev
    await openExecutive(page)
    if (await checkbox.isChecked()) {
      await checkbox.uncheck()
      await save(page)
    }
  }
})

test("หน้าตั้งค่าระบบ — เปลี่ยนปีแล้วบันทึก ค่าที่เลือกต้องไม่เด้งกลับ", async ({ page }) => {
  const yearMode = page.locator("#yearMode")
  const saveSettings = async () => {
    await page.getByRole("button", { name: COMMON.saveChanges }).click()
    await expect(
      page.locator("[data-slot='alert']").filter({ hasText: "บันทึกค่าระบบเรียบร้อยแล้ว" }),
    ).toBeVisible()
    await expect(page.getByRole("button", { name: COMMON.saveChanges })).toBeEnabled()
  }

  await page.goto("/admin/settings")
  const original = await yearMode.inputValue()
  const changed = original === "CALENDAR" ? "FISCAL" : "CALENDAR"

  try {
    await yearMode.selectOption(changed)
    await saveSettings()
    await expect(yearMode).toHaveValue(changed)

    // ปุ่มยกเลิกต้องย้อนไปค่าที่บันทึกล่าสุด
    await page.getByRole("button", { name: COMMON.cancel }).click()
    await expect(yearMode).toHaveValue(changed)
  } finally {
    await page.goto("/admin/settings")
    await yearMode.selectOption(original)
    await saveSettings()
  }
})
