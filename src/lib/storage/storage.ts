import "server-only"

import type { Readable } from "node:stream"

import { LocalFsStorage } from "./local-fs"
import { R2Storage, readR2Config } from "./r2"
import type { StorageAdapter, StorageKey } from "./types"

// เลือกที่เก็บไฟล์แนบจาก env — ผู้เรียกทุกที่ใช้ `storage` ตัวเดียวนี้ ไม่รู้ว่าข้างหลังเป็นอะไร
//
//   ตั้ง R2_* ครบ     → R2Storage   (Vercel / production)
//   ไม่ได้ตั้ง R2_* เลย → LocalFsStorage (เครื่อง dev · integration test · Docker เดิม)
//   ตั้งไว้บางตัว      → โยน error (readR2Config) ไม่ตกไปใช้ดิสก์เงียบ ๆ
//
// ⚠️ บน Vercel ถ้าไม่มี R2 ต้องพังทันที ห้ามตกไปใช้ LocalFs — ดิสก์ของ function หายเมื่อ instance
// ถูกปิด ผู้ใช้จะเห็นว่าแนบไฟล์สำเร็จ แล้วไฟล์หายไปเองในอีกไม่กี่นาที
//
// เลือกตอนเรียกใช้ครั้งแรก ไม่ใช่ตอน import — `next build` import โมดูลนี้ตอนเก็บข้อมูลหน้า
// ถ้าเลือกตอน import build จะพังบน environment ที่ยังไม่ได้ตั้ง R2 ทั้งที่ยังไม่มีใครแนบไฟล์

let selected: StorageAdapter | null = null

function resolveStorage(): StorageAdapter {
  if (selected) return selected

  const r2 = readR2Config()

  if (r2) {
    selected = new R2Storage(r2)
  } else if (process.env.VERCEL) {
    throw new Error("บน Vercel ต้องตั้งค่า R2_* ให้ครบ — ดิสก์ของ function ไม่ถาวร ไฟล์แนบจะหาย")
  } else {
    selected = new LocalFsStorage()
  }

  return selected
}

/**
 * ที่เก็บที่รับไฟล์ตรงจากเบราว์เซอร์ได้ (presigned URL) — มีเฉพาะตอนใช้ R2
 *
 * คืน null บนเครื่อง dev (LocalFs) → UI ตกไปส่งไฟล์ผ่าน Server Action แบบเดิม
 * ซึ่งรับได้ถึง 52MB ตาม next.config.ts เพราะไม่มีเพดาน 4.5MB ของ Vercel
 */
export function getDirectUploadStorage(): R2Storage | null {
  const resolved = resolveStorage()
  return resolved instanceof R2Storage ? resolved : null
}

/** ตัวที่ทั้งระบบใช้ร่วมกัน */
export const storage: StorageAdapter = {
  put: (key: StorageKey, data: Readable | Uint8Array) => resolveStorage().put(key, data),
  get: (key: StorageKey) => resolveStorage().get(key),
  exists: (key: StorageKey) => resolveStorage().exists(key),
  delete: (key: StorageKey) => resolveStorage().delete(key),
}
