import "dotenv/config"

import { afterAll, beforeEach, describe, expect, it } from "vitest"

import { checkRateLimit, clearRateLimits, PUBLIC_FORM_LIMIT, resetRateLimit } from "@/lib/auth"
import { prisma } from "@/lib/db"
import { requestPasswordReset } from "@/server/services/auth.service"

import { __resetRequestState } from "../stubs/next-headers"

// rate limit ต่อ IP ในตาราง rate_limits (spec §8.4 · ขั้นที่ 3 ขึ้น Vercel 1 ม.ค. 2570)
//
// เดิมเป็น Map ใน memory · บน Vercel คำขอกระจายไปหลาย instance ตัวนับจึงต้องอยู่ที่เดียวกัน
// เทสต์นี้ยิงฐานข้อมูลจริง และใช้ key ที่ขึ้นต้นด้วย PREFIX เท่านั้น ไม่แตะของจริงของใคร

const PREFIX = "itest-rl:"
const WINDOW = 60_000

beforeEach(async () => {
  await clearRateLimits(PREFIX)
})

afterAll(async () => {
  await clearRateLimits(PREFIX)
  // IP ของ IT_IP ใช้ในเคสยิงผ่าน service — ล้างทิ้งไม่ให้ค้างไปกระทบเทสต์อื่น
  await clearRateLimits("reset:203.0.113.77")
})

describe("checkRateLimit (เก็บในฐานข้อมูล)", () => {
  it("ผ่านได้ครบตามโควตา แล้วครั้งถัดไปถูกปฏิเสธ", async () => {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      expect((await checkRateLimit(`${PREFIX}a`, 3, WINDOW)).allowed).toBe(true)
    }

    const blocked = await checkRateLimit(`${PREFIX}a`, 3, WINDOW)
    expect(blocked.allowed).toBe(false)
    expect(blocked.remaining).toBe(0)
  })

  it("นับแยกกันคนละ key — IP หนึ่งถูกบล็อกต้องไม่ลามไปอีก IP", async () => {
    for (let attempt = 1; attempt <= 3; attempt += 1) await checkRateLimit(`${PREFIX}a`, 3, WINDOW)

    expect((await checkRateLimit(`${PREFIX}a`, 3, WINDOW)).allowed).toBe(false)
    expect((await checkRateLimit(`${PREFIX}b`, 3, WINDOW)).allowed).toBe(true)
  })

  it("resetRateLimit ล้างประวัติของ key นั้น — ใช้ตอนล็อกอินสำเร็จ", async () => {
    for (let attempt = 1; attempt <= 3; attempt += 1) await checkRateLimit(`${PREFIX}a`, 3, WINDOW)
    expect((await checkRateLimit(`${PREFIX}a`, 3, WINDOW)).allowed).toBe(false)

    await resetRateLimit(`${PREFIX}a`)

    expect((await checkRateLimit(`${PREFIX}a`, 3, WINDOW)).allowed).toBe(true)
  })

  it("หน้าต่างหมดอายุแล้วเริ่มนับใหม่", async () => {
    const short = 1_000

    await checkRateLimit(`${PREFIX}a`, 1, short)
    expect((await checkRateLimit(`${PREFIX}a`, 1, short)).allowed).toBe(false)

    await new Promise((resolve) => setTimeout(resolve, short + 200))

    expect((await checkRateLimit(`${PREFIX}a`, 1, short)).allowed).toBe(true)
  })

  // เหตุผลที่ย้ายมาฐานข้อมูลตั้งแต่แรก: คำขอพร้อมกันจากหลาย instance ต้องนับรวมกันถูก
  // ถ้าอ่านค่าแล้วค่อยเขียน (ไม่ใช่ upsert คำสั่งเดียว) จะมีคำขอหลุดด่านเกินโควตา
  it("ยิงพร้อมกัน 20 คำขอ โควตา 5 → ผ่านแค่ 5 พอดี", async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, () => checkRateLimit(`${PREFIX}burst`, 5, WINDOW)),
    )

    expect(results.filter((result) => result.allowed)).toHaveLength(5)

    const row = await prisma.rateLimit.findUnique({ where: { key: `${PREFIX}burst` } })
    expect(row?.hits).toBe(20)
  })

  it("resetAt ห่างจากต้นหน้าต่างเท่าความยาวหน้าต่าง", async () => {
    const result = await checkRateLimit(`${PREFIX}a`, 3, WINDOW)
    const row = await prisma.rateLimit.findUniqueOrThrow({ where: { key: `${PREFIX}a` } })

    expect(result.resetAt.getTime() - row.windowStart.getTime()).toBe(WINDOW)
  })
})

// คุมบั๊กที่เกือบหลุดตอนย้าย: checkRateLimit กลายเป็น async แล้วผู้เรียกลืม await
// ด่านจะไม่บล็อกอะไรเลยโดยไม่มี error ให้เห็น (lint ไม่มีกฎ no-floating-promises มาช่วย)
describe("ด่านของ service ต้องบล็อกจริง", () => {
  it("ขอรีเซ็ตรหัสผ่านเกินเพดานจาก IP เดียว → ครั้งที่เกินถูกปฏิเสธด้วย RATE_LIMIT", async () => {
    __resetRequestState({ "user-agent": "integration-test", "x-forwarded-for": "203.0.113.77" })
    await clearRateLimits("reset:203.0.113.77")

    for (let attempt = 1; attempt <= PUBLIC_FORM_LIMIT; attempt += 1) {
      await requestPasswordReset(`nobody-${attempt}@example.invalid`)
    }

    await expect(requestPasswordReset("nobody-over@example.invalid")).rejects.toMatchObject({
      code: "RATE_LIMIT",
    })
  })
})
