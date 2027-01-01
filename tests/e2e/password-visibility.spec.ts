import { expect, test, type Page } from "@playwright/test"

import { CHANGE_PASSWORD, LOGIN, PASSWORD_INPUT, REGISTER } from "@/constants/ui"

// ปุ่มเปิด/ปิดการแสดงรหัส — ต้องมีครบทุกช่องรหัสผ่านในระบบ

/** กดดูแล้วซ่อนกลับ · ค่าที่พิมพ์ต้องไม่หาย และฟอร์มต้องไม่ถูกส่ง */
async function expectToggle(page: Page, id: string, label: string) {
  const input = page.locator(`#${id}`)
  const url = page.url()

  await input.fill("Abc-12345")
  await expect(input).toHaveAttribute("type", "password")

  await page.getByRole("button", { name: PASSWORD_INPUT.show(label), exact: true }).click()
  await expect(input).toHaveAttribute("type", "text")
  await expect(input).toHaveValue("Abc-12345")

  await page.getByRole("button", { name: PASSWORD_INPUT.hide(label), exact: true }).click()
  await expect(input).toHaveAttribute("type", "password")
  await expect(input).toHaveValue("Abc-12345")
  expect(page.url()).toBe(url)
}

/** จับช่องรหัสผ่านที่เพิ่มเข้ามาทีหลังแล้วลืมใช้ PasswordInput */
async function expectFieldCount(page: Page, count: number) {
  await expect(page.locator("input[type='password']")).toHaveCount(count)
}

test.describe("ยังไม่ล็อกอิน", () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test("หน้าเข้าสู่ระบบ", async ({ page }) => {
    await page.goto("/login")
    await expectFieldCount(page, 1)
    await expectToggle(page, "password", LOGIN.password)
  })

  test("หน้าลงทะเบียน — สองช่องเปิด/ปิดแยกกัน", async ({ page }) => {
    await page.goto("/register")
    await expectFieldCount(page, 2)
    await expectToggle(page, "password", REGISTER.password)
    await expectToggle(page, "confirmPassword", REGISTER.confirmPassword)

    await page
      .getByRole("button", { name: PASSWORD_INPUT.show(REGISTER.password), exact: true })
      .click()
    await expect(page.locator("#password")).toHaveAttribute("type", "text")
    await expect(page.locator("#confirmPassword")).toHaveAttribute("type", "password")
  })
})

test("หน้าเปลี่ยนรหัสผ่าน — ครบทั้งสามช่อง", async ({ page }) => {
  await page.goto("/change-password")
  await expectFieldCount(page, 3)
  await expectToggle(page, "currentPassword", CHANGE_PASSWORD.currentPassword)
  await expectToggle(page, "newPassword", CHANGE_PASSWORD.newPassword)
  await expectToggle(page, "confirmPassword", CHANGE_PASSWORD.confirmPassword)
})
