import { describe, expect, it } from "vitest"

import { R2Storage, readR2Config } from "./r2"

const FULL = {
  R2_ACCOUNT_ID: "a".repeat(32),
  R2_BUCKET: "krirk-saraban",
  R2_ACCESS_KEY_ID: "b".repeat(32),
  R2_SECRET_ACCESS_KEY: "c".repeat(64),
}

describe("readR2Config", () => {
  it("ไม่ได้ตั้งเลย → null (ตกไปใช้ดิสก์บนเครื่อง dev)", () => {
    expect(readR2Config({})).toBeNull()
  })

  it("ค่าว่างหรือมีแต่ช่องว่างถือว่าไม่ได้ตั้ง", () => {
    expect(readR2Config({ R2_ACCOUNT_ID: "", R2_BUCKET: "  " })).toBeNull()
  })

  it("ตั้งครบ → คืนค่าที่ตัดช่องว่างหัวท้ายแล้ว", () => {
    expect(readR2Config({ ...FULL, R2_BUCKET: " krirk-saraban \n" })).toEqual({
      accountId: FULL.R2_ACCOUNT_ID,
      bucket: "krirk-saraban",
      accessKeyId: FULL.R2_ACCESS_KEY_ID,
      secretAccessKey: FULL.R2_SECRET_ACCESS_KEY,
    })
  })

  // ตั้งไว้บางตัวแปลว่าตั้งใจใช้ R2 แต่ลืม · ถ้าตกไปใช้ดิสก์เงียบ ๆ ไฟล์จะหายบน Vercel
  it("ตั้งไว้ไม่ครบ → โยน error พร้อมบอกว่าขาดตัวไหน", () => {
    expect(() => readR2Config({ ...FULL, R2_SECRET_ACCESS_KEY: "" })).toThrow(/secretAccessKey/)
  })

  it("ข้อความ error ต้องไม่มีค่ากุญแจที่ตั้งไว้ติดออกไป", () => {
    try {
      readR2Config({ ...FULL, R2_BUCKET: "" })
    } catch (error) {
      expect(String(error)).not.toContain(FULL.R2_SECRET_ACCESS_KEY)
      expect(String(error)).not.toContain(FULL.R2_ACCESS_KEY_ID)
    }
  })
})

describe("R2Storage — key ต้องเป็น UUID เท่านั้น", () => {
  const storage = new R2Storage({
    accountId: FULL.R2_ACCOUNT_ID,
    bucket: FULL.R2_BUCKET,
    accessKeyId: FULL.R2_ACCESS_KEY_ID,
    secretAccessKey: FULL.R2_SECRET_ACCESS_KEY,
  })

  // ตรวจก่อนยิงคำขอออกไป — key แปลก ๆ ต้องไม่มีวันถึง R2
  it.each(["../attachments/x", "incoming/abc", "", "not-a-uuid"])("ปฏิเสธ %j", async (key) => {
    await expect(storage.get(key)).rejects.toThrow(/UUID/)
    await expect(storage.exists(key)).rejects.toThrow(/UUID/)
    await expect(storage.delete(key)).rejects.toThrow(/UUID/)
  })
})
