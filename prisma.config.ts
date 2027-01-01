import "dotenv/config"
import { defineConfig } from "prisma/config"

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx prisma/seed.ts",
  },
  // CLI (migrate/db/studio) ใช้ DIRECT_URL ถ้ามี — บน Neon ต้องต่อตรง ไม่ผ่าน PgBouncer
  // เพราะ migrate ใช้ advisory lock ระดับ session ซึ่ง pooler โหมด transaction ไม่รองรับ
  // แอปตอนรันยังอ่าน DATABASE_URL (pooled) เองที่ src/lib/db.ts ไม่ผ่านไฟล์นี้
  // บนเครื่อง dev ไม่ต้องตั้ง DIRECT_URL — ตกไปใช้ DATABASE_URL เหมือนเดิม
  datasource: {
    url: process.env["DIRECT_URL"] || process.env["DATABASE_URL"],
  },
})
