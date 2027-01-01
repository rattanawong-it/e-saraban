import "server-only"

// การป้องกัน brute force (spec §8.4)
//
// สองชั้นที่ทำงานคนละหน้าที่:
//   1. **ต่อบัญชี** — failedLoginCount ในตาราง User + lockedUntil แบบ exponential backoff
//      (computeLockUntil ข้างล่าง)
//   2. **ต่อ IP** — ตัวนับในตาราง rate_limits (ip-rate-limit.ts)
//      กันคนยิงสุ่ม username รัว ๆ ซึ่งชั้นที่ 1 จับไม่ได้เพราะแต่ละบัญชีผิดแค่ครั้งเดียว
//
// ไฟล์นี้เก็บเฉพาะค่าคงที่และฟังก์ชันที่ไม่แตะฐานข้อมูล — unit test จึงรันได้โดยไม่ต้องมี Postgres
// (เดิมชั้นที่ 2 เก็บใน Map ของ process · ย้ายไปฐานข้อมูลตอนขึ้น Vercel 1 ม.ค. 2570)

export interface RateLimitResult {
  allowed: boolean
  /** จำนวนครั้งที่เหลือในหน้าต่างนี้ */
  remaining: number
  /** เวลาที่หน้าต่างจะรีเซ็ต */
  resetAt: Date
}

/** จำนวนครั้งที่ยอมให้ผิดต่อ IP ใน 15 นาที — หลวมกว่าระดับบัญชีเพราะ IP เดียวอาจมีหลายคนใช้ */
export const LOGIN_IP_LIMIT = 30
export const LOGIN_IP_WINDOW_MS = 15 * 60 * 1000

// ── หน้าที่เปิดให้คนนอกใช้โดยไม่ต้องล็อกอิน (spec §8.4) ────────────────────
//
// สองหน้านี้ยิงซ้ำ ๆ ได้โดยไม่ต้องมีบัญชี ถ้าไม่จำกัดก็สร้างคำขอค้างคิวให้ผู้ดูแลได้ไม่จำกัด
// และหน้าลืมรหัสผ่านยังใช้ยิงถามได้ว่าอีเมลไหนมีอยู่จริงในระบบ (แม้ข้อความตอบจะเหมือนกันหมด
// แต่การยิงจำนวนมากคือการกวาดรายชื่อ) · ตั้งหลวมพอสำหรับคนใช้จริงที่กรอกผิดแล้วลองใหม่
export const PUBLIC_FORM_LIMIT = 10
export const PUBLIC_FORM_WINDOW_MS = 15 * 60 * 1000

/**
 * คำนวณเวลาปลดล็อกแบบ exponential backoff (spec §8.4)
 *
 * ผิดครบ threshold ครั้งแรก → ล็อก base นาที
 * ผิดครบอีกรอบ            → ล็อก base × 2 นาที · รอบถัดไป × 4 … เพดาน 24 ชม.
 *
 * คืน `null` เมื่อยังไม่ถึงเกณฑ์ล็อก
 */
export function computeLockUntil(
  failedCount: number,
  threshold: number,
  baseMinutes: number,
  now: Date = new Date(),
): Date | null {
  if (failedCount < threshold) return null

  const overflows = Math.floor(failedCount / threshold) - 1
  const minutes = Math.min(baseMinutes * 2 ** overflows, 24 * 60)

  return new Date(now.getTime() + minutes * 60 * 1000)
}
