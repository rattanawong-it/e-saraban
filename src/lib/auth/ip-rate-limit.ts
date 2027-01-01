import "server-only"

import { prisma } from "@/lib/db"

import type { RateLimitResult } from "./rate-limit"

// rate limit ต่อ IP (spec §8.4 ชั้นที่ 2) — เก็บในตาราง rate_limits ของ Postgres
//
// เดิมเก็บใน Map ของ process · ย้ายมาฐานข้อมูลตอนขึ้น Vercel (ขั้นที่ 3 · 1 ม.ค. 2570)
// เพราะคำขอแต่ละครั้งอาจไปตก instance คนละตัว ตัวนับใน memory จึงเห็นไม่ครบ
//
// หน้าต่างแบบคงที่นับจากคำขอแรก (ไม่ใช่ sliding window แบบเดิม) — แลกความแม่นเล็กน้อย
// กับการนับ + ตัดสินจบในคำสั่ง SQL เดียว:
//   - ไม่มีช่องให้สองคำขอพร้อมกันอ่านค่าเดิมแล้วผ่านด่านทั้งคู่ (upsert ล็อกแถวให้เอง)
//   - เวลาใช้ now() ของฐานข้อมูล ไม่ใช่นาฬิกาของแต่ละ instance ที่อาจเหลื่อมกัน
//
// ⚠️ แตะฐานข้อมูลทุกครั้งที่มีคนกดล็อกอิน — ยอมได้เพราะล็อกอินต้อง query ตาราง users อยู่แล้ว

/** โอกาสที่จะกวาดแถวหมดอายุทิ้งในแต่ละครั้ง — ไม่ต้องมี cron แยก และไม่เพิ่มงานให้ทุกคำขอ */
const SWEEP_PROBABILITY = 0.01

/**
 * นับคำขอหนึ่งครั้งแล้วบอกว่าผ่านหรือไม่
 *
 * @param key      ตัวระบุผู้เรียก เช่น `login:203.0.113.5`
 * @param limit    จำนวนครั้งสูงสุดในหน้าต่าง
 * @param windowMs ความยาวหน้าต่างเป็นมิลลิวินาที
 */
export async function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number,
): Promise<RateLimitResult> {
  // หน้าต่างเก่าหมดอายุ → เริ่มนับ 1 ใหม่ · ยังไม่หมด → บวกหนึ่ง
  // make_interval รับวินาทีเป็นทศนิยมได้ จึงส่งเป็นพารามิเตอร์ตัวเลข ไม่ต่อสตริง SQL เอง
  const rows = await prisma.$queryRaw<{ hits: number; windowStart: Date }[]>`
    INSERT INTO "rate_limits" ("key", "windowStart", "hits")
    VALUES (${key}, now(), 1)
    ON CONFLICT ("key") DO UPDATE SET
      "hits" = CASE
        WHEN "rate_limits"."windowStart" <= now() - make_interval(secs => ${windowMs / 1000})
        THEN 1
        ELSE "rate_limits"."hits" + 1
      END,
      "windowStart" = CASE
        WHEN "rate_limits"."windowStart" <= now() - make_interval(secs => ${windowMs / 1000})
        THEN now()
        ELSE "rate_limits"."windowStart"
      END
    RETURNING "hits", "windowStart"
  `

  const row = rows[0]
  if (!row) throw new Error(`rate limit ไม่ได้ค่ากลับมาจากฐานข้อมูล (key=${key})`)

  // แถวที่ไม่มีใครแตะเกิน 1 วันลบทิ้งได้ — ยาวกว่าหน้าต่างที่ใช้จริงทุกตัว (15 นาที)
  if (Math.random() < SWEEP_PROBABILITY) {
    await prisma.$executeRaw`DELETE FROM "rate_limits" WHERE "windowStart" < now() - interval '1 day'`
  }

  return {
    allowed: row.hits <= limit,
    remaining: Math.max(limit - row.hits, 0),
    resetAt: new Date(row.windowStart.getTime() + windowMs),
  }
}

/** ล้างประวัติของ key นั้น — เรียกเมื่อ login สำเร็จ */
export async function resetRateLimit(key: string): Promise<void> {
  await prisma.rateLimit.deleteMany({ where: { key } })
}

/** ใช้ในเทสต์เท่านั้น — ล้างเฉพาะ key ที่ขึ้นต้นด้วย prefix ไม่ลบของคนอื่นทั้งตาราง */
export async function clearRateLimits(prefix: string): Promise<void> {
  await prisma.rateLimit.deleteMany({ where: { key: { startsWith: prefix } } })
}
