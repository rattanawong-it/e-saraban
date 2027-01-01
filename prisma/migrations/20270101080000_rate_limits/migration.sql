-- ตัวนับ rate limit ต่อ IP ย้ายจาก memory มาไว้ในฐานข้อมูล (ขั้นที่ 3 · ขึ้น Vercel 1 ม.ค. 2570)
-- memory ของแต่ละ instance เห็นคำขอไม่ครบ ด่านกัน brute force จึงแทบไม่ทำงานบน Vercel
-- CreateTable
CREATE TABLE "rate_limits" (
    "key" TEXT NOT NULL,
    "windowStart" TIMESTAMPTZ(3) NOT NULL,
    "hits" INTEGER NOT NULL,

    CONSTRAINT "rate_limits_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "rate_limits_windowStart_idx" ON "rate_limits"("windowStart");

