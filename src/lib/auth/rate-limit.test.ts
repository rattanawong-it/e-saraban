import { describe, expect, it } from "vitest"

import { computeLockUntil, PUBLIC_FORM_LIMIT, PUBLIC_FORM_WINDOW_MS } from "./rate-limit"

// spec §8.4 — ค่าคงที่ของด่านกัน brute force และ backoff ต่อบัญชี
// ตัวนับต่อ IP ย้ายไปอยู่ในฐานข้อมูลแล้ว → เทสต์อยู่ที่ tests/integration/rate-limit.test.ts

describe("เพดานของหน้าที่ไม่ต้องล็อกอิน", () => {
  it("หน้าที่เปิดให้คนนอกใช้ต้องมีเพดานที่ไม่หลวมเกินไป", () => {
    expect(PUBLIC_FORM_LIMIT).toBeLessThanOrEqual(10)
    expect(PUBLIC_FORM_WINDOW_MS).toBeGreaterThanOrEqual(10 * 60 * 1000)
  })
})

describe("computeLockUntil — exponential backoff (§8.4)", () => {
  it("ยังไม่ถึงเกณฑ์ก็ยังไม่ล็อก", () => {
    expect(computeLockUntil(4, 5, 15)).toBeNull()
  })

  it("ผิดครบรอบแรกล็อกตามฐาน · รอบถัดไปคูณสอง", () => {
    const now = Date.now()
    const first = computeLockUntil(5, 5, 15)
    const second = computeLockUntil(10, 5, 15)

    expect(first).not.toBeNull()
    expect(second).not.toBeNull()
    expect((second as Date).getTime() - now).toBeGreaterThan((first as Date).getTime() - now)
  })
})
