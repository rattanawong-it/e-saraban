import type { NextConfig } from "next"

const nextConfig: NextConfig = {
  // สร้าง .next/standalone สำหรับ Docker image — คัดเฉพาะไฟล์ที่รันจริง
  // ทำให้ image ปลายทางไม่ต้องมี node_modules ทั้งก้อน (spec §11.1 deploy ด้วย Docker Compose)
  output: "standalone",

  // ⚠️ ตัวไล่หาไฟล์ของ Next เห็น path ของที่เก็บไฟล์แนบใน LocalFsStorage แล้ว
  // **ก๊อปไฟล์แนบจริงเข้าไปใน .next/standalone ด้วย** → ไฟล์ของผู้ใช้ติดไปกับ Docker image
  // ตอนรัน volume จะทับทับโฟลเดอร์นี้ก็จริง แต่ไฟล์ยังนอนอยู่ใน layer ของ image ตลอดไป
  outputFileTracingExcludes: {
    "*": ["./storage/**"],
  },

  // ฟอนต์ Sarabun ถูกอ่านด้วย readFile(path.join(process.cwd(), ...)) ตอนรัน
  // ตัวไล่หาไฟล์ของ Next มองไม่เห็น path ที่ประกอบขึ้นตอนรันแบบนี้ บน Vercel ไฟล์จะ
  // ไม่ติดไปกับ function → ลายน้ำ PDF และรายงาน PDF พังเฉพาะบนเครื่องจริง (local ผ่านเสมอ)
  outputFileTracingIncludes: {
    "/**": ["./src/lib/pdf/fonts/**"],
  },

  experimental: {
    serverActions: {
      // spec §8.3 จำกัดไฟล์แนบ 50MB · ค่าปริยายของ Server Action คือ 1MB
      // เผื่อ overhead ของ multipart boundary ไว้อีกเล็กน้อย และต้องไม่เกิน
      // client_max_body_size ของ nginx ใน docker/nginx/conf.d/default.conf
      bodySizeLimit: "52mb",
    },
  },
}

export default nextConfig
