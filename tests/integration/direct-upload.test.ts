import "dotenv/config"

import { createHash } from "node:crypto"

import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { PERMISSIONS, type GrantedPermissions } from "@/lib/authz"
import { prisma } from "@/lib/db"
import { getDirectUploadStorage, readR2Config, storage } from "@/lib/storage"
import type { ServiceContext } from "@/server/context"
import {
  completeDirectUpload,
  openAttachment,
  prepareDirectUpload,
} from "@/server/services/attachment.service"
import { createDocument } from "@/server/services/document.service"

// อัปโหลดตรงจากเบราว์เซอร์เข้า R2 ผ่าน presigned URL (ขั้นที่ 2b · มติขึ้น Vercel 1 ม.ค. 2570)
//
// ชุด "direct" ยิง R2 ตัวจริง — รันเฉพาะเมื่อมี R2_* ใน env เท่านั้น
// บนเครื่อง dev / CI ปกติไม่มี จึงเหลือแค่ชุด "server" ที่ยืนยันว่าตกไปใช้ Server Action แบบเดิม
//
// รันกับ R2 โดย **ไม่แตะ Neon** (ดึงเฉพาะ R2_* ห้าม source .env.deploy ทั้งไฟล์):
//   eval "$(grep -E '^R2_[A-Z_]+=' .env.deploy | sed 's/^/export /')"
//   pnpm vitest run --config vitest.integration.config.mts tests/integration/direct-upload.test.ts

const PREFIX = "[integration-direct-upload]"
const HAS_R2 = readR2Config() !== null

/** PDF ที่เล็กที่สุดที่ magic number %PDF ยังผ่าน */
const PDF_BYTES = new Uint8Array([
  0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a,
])

/** อ้างว่าเป็น PDF แต่เนื้อในเป็น zip */
const FAKE_PDF_BYTES = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])

const PERMS = {
  [PERMISSIONS.DOCUMENT_CREATE]: "ORG",
  [PERMISSIONS.DOCUMENT_READ]: "ORG",
  [PERMISSIONS.ATTACHMENT_UPLOAD]: "ORG",
  [PERMISSIONS.ATTACHMENT_DOWNLOAD]: "ORG",
  [PERMISSIONS.CONFIDENTIAL_ACCESS]: "ORG",
} as GrantedPermissions

let ctx: ServiceContext
let otherUserId: string
let documentTypeId: string
const createdDocumentIds: string[] = []

beforeAll(async () => {
  const tenant = await prisma.tenant.findUnique({ where: { code: "KRIRK" } })
  const orgUnit = await prisma.orgUnit.findFirst({ where: { code: "510000" } })
  const user = await prisma.user.findFirst({ where: { username: "registrar" } })
  if (!tenant || !orgUnit || !user) throw new Error("ยังไม่ได้ seed — รัน pnpm db:seed ก่อน")

  const other = await prisma.user.findFirst({
    where: { tenantId: tenant.id, NOT: { id: user.id } },
  })
  if (!other) throw new Error("ต้องมีผู้ใช้อย่างน้อยสองคนจาก seed")
  otherUserId = other.id

  const documentType = await prisma.documentType.upsert({
    where: { tenantId_code: { tenantId: tenant.id, code: "TEST_DIRECT_UPLOAD" } },
    update: {},
    create: {
      tenantId: tenant.id,
      code: "TEST_DIRECT_UPLOAD",
      nameTh: "ประเภททดสอบอัปโหลดตรง",
      direction: "INTERNAL",
      defaultBookCode: "TESTDIRECT",
    },
  })
  documentTypeId = documentType.id

  ctx = {
    userId: user.id,
    tenantId: tenant.id,
    isActive: true,
    activeOrgUnitId: orgUnit.id,
    activeOrgUnitPath: orgUnit.path,
    orgUnitIds: [orgUnit.id],
    roleCodes: ["CENTRAL_REGISTRAR"],
    permissions: PERMS,
    clearanceLevel: 3,
    sessionId: "integration-test",
    ip: "127.0.0.1",
    userAgent: "vitest",
  }
})

afterAll(async () => {
  if (!ctx) return

  // เก็บของที่รอบก่อนหน้าค้างไว้ด้วย (ถ้ารอบนั้นพังกลางทาง) — หาจาก prefix ของชื่อเรื่อง
  const leftovers = await prisma.document.findMany({
    where: { subject: { startsWith: PREFIX } },
    select: { id: true },
  })
  for (const { id } of leftovers) if (!createdDocumentIds.includes(id)) createdDocumentIds.push(id)

  const attachments = await prisma.attachment.findMany({
    where: { documentId: { in: createdDocumentIds } },
    select: { storageKey: true },
  })
  for (const { storageKey } of attachments) await storage.delete(storageKey).catch(() => undefined)

  // เอกสารลับมี ACL ที่สร้างอัตโนมัติ — ต้องลบก่อนตัวเอกสาร ไม่งั้นติด FK
  await prisma.documentAcl.deleteMany({ where: { documentId: { in: createdDocumentIds } } })
  await prisma.attachment.deleteMany({ where: { documentId: { in: createdDocumentIds } } })
  await prisma.documentAction.deleteMany({ where: { documentId: { in: createdDocumentIds } } })
  await prisma.notification.deleteMany({ where: { refId: { in: createdDocumentIds } } })
  await prisma.document.deleteMany({ where: { id: { in: createdDocumentIds } } })
  await prisma.documentType.deleteMany({ where: { code: "TEST_DIRECT_UPLOAD" } })
})

async function newDocument(confidentialityLevel = 0) {
  const document = await createDocument(ctx, {
    documentTypeId,
    subject: `${PREFIX} ชั้น ${confidentialityLevel}`,
    confidentialityLevel,
    urgencyLevel: 0,
    recipients: [],
  })
  createdDocumentIds.push(document.id)
  return document
}

async function readAll(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks)
}

/** ทำตัวเป็นเบราว์เซอร์: PUT ไฟล์ตรงเข้า presigned URL */
function browserPut(url: string, body: Uint8Array, contentType: string) {
  // new Uint8Array() ให้ได้ ArrayBuffer จริง — type ของ fetch ไม่รับ ArrayBufferLike
  return fetch(url, {
    method: "PUT",
    body: new Uint8Array(body),
    headers: { "Content-Type": contentType },
  })
}

async function prepareDirect(documentId: string, bytes: Uint8Array, mimeType = "application/pdf") {
  const prepared = await prepareDirectUpload(ctx, {
    documentId,
    fileName: "ทดสอบ.pdf",
    mimeType,
    sizeBytes: bytes.byteLength,
  })
  if (prepared.mode !== "direct") throw new Error("คาดว่าจะได้ mode direct")
  return prepared
}

describe.runIf(!HAS_R2)("ไม่ได้ตั้ง R2 (เครื่อง dev / CI)", () => {
  it("prepareDirectUpload ตอบ mode server → UI ตกไปส่งผ่าน Server Action แบบเดิม", async () => {
    const document = await newDocument()

    const prepared = await prepareDirectUpload(ctx, {
      documentId: document.id,
      fileName: "a.pdf",
      mimeType: "application/pdf",
      sizeBytes: PDF_BYTES.byteLength,
    })

    expect(prepared).toEqual({ mode: "server" })
  })
})

describe.runIf(HAS_R2)("อัปโหลดตรงเข้า R2 จริง", () => {
  it("ขอ URL → PUT → complete ได้ไฟล์แนบที่เปิดอ่านกลับได้ตรงทุก byte และที่พักถูกลบ", async () => {
    const document = await newDocument()
    const prepared = await prepareDirect(document.id, PDF_BYTES)

    const put = await browserPut(prepared.uploadUrl, PDF_BYTES, "application/pdf")
    expect(put.status).toBe(200)

    const attachment = await completeDirectUpload(ctx, {
      documentId: document.id,
      uploadId: prepared.uploadId,
      fileName: "ทดสอบ.pdf",
    })

    expect(attachment.sizeBytes).toBe(PDF_BYTES.byteLength)
    expect(attachment.sha256).toBe(createHash("sha256").update(PDF_BYTES).digest("hex"))

    const opened = await openAttachment(ctx, attachment.id)
    expect(new Uint8Array(await readAll(opened.stream))).toEqual(PDF_BYTES)

    const direct = getDirectUploadStorage()!
    const key = direct.incomingKey(ctx.userId, document.id, prepared.uploadId)
    expect(await direct.readIncoming(key, 1024)).toBeNull()
  })

  // Content-Length ถูกเซ็นลง URL — เพดานขนาดที่ตรวจตอนขอจึงบังคับใช้จริง ไม่ใช่แค่ตัวเลขที่ client แจ้ง
  it("PUT ไฟล์ใหญ่กว่าที่ขอไว้ → R2 ปฏิเสธ", async () => {
    const document = await newDocument()
    const prepared = await prepareDirect(document.id, PDF_BYTES)

    const bigger = new Uint8Array(PDF_BYTES.byteLength + 1024)
    bigger.set(PDF_BYTES)

    const put = await browserPut(prepared.uploadUrl, bigger, "application/pdf")
    expect(put.ok).toBe(false)
  })

  it("PUT ด้วย Content-Type คนละชนิดกับที่ขอไว้ → R2 ปฏิเสธ", async () => {
    const document = await newDocument()
    const prepared = await prepareDirect(document.id, PDF_BYTES)

    const put = await browserPut(prepared.uploadUrl, PDF_BYTES, "image/png")
    expect(put.ok).toBe(false)
  })

  it("คนอื่นเอา uploadId ของเราไป complete ไม่ได้ — key ผูกกับผู้อัปโหลด", async () => {
    const document = await newDocument()
    const prepared = await prepareDirect(document.id, PDF_BYTES)
    await browserPut(prepared.uploadUrl, PDF_BYTES, "application/pdf")

    await expect(
      completeDirectUpload(
        { ...ctx, userId: otherUserId },
        { documentId: document.id, uploadId: prepared.uploadId, fileName: "ขโมย.pdf" },
      ),
    ).rejects.toThrow(/ไม่พบไฟล์ที่อัปโหลด/)

    expect(await prisma.attachment.count({ where: { documentId: document.id } })).toBe(0)

    // เจ้าของตัวจริงยัง complete ได้ตามปกติ
    const attachment = await completeDirectUpload(ctx, {
      documentId: document.id,
      uploadId: prepared.uploadId,
      fileName: "ของจริง.pdf",
    })
    expect(attachment.fileName).toBe("ของจริง.pdf")
  })

  it("เนื้อไฟล์ไม่ตรงชนิดที่แจ้ง → ถูกปฏิเสธตอน complete และที่พักถูกลบทิ้ง", async () => {
    const document = await newDocument()
    const prepared = await prepareDirect(document.id, FAKE_PDF_BYTES)
    await browserPut(prepared.uploadUrl, FAKE_PDF_BYTES, "application/pdf")

    await expect(
      completeDirectUpload(ctx, {
        documentId: document.id,
        uploadId: prepared.uploadId,
        fileName: "ปลอม.pdf",
      }),
    ).rejects.toThrow(/เนื้อไฟล์ไม่ตรง/)

    const direct = getDirectUploadStorage()!
    const key = direct.incomingKey(ctx.userId, document.id, prepared.uploadId)
    expect(await direct.readIncoming(key, 1024)).toBeNull()
  })

  it("เอกสารลับ → เก็บใน R2 แบบเข้ารหัส ไม่ใช่ไฟล์ที่ browser ส่งมา", async () => {
    const document = await newDocument(2)
    const prepared = await prepareDirect(document.id, PDF_BYTES)
    await browserPut(prepared.uploadUrl, PDF_BYTES, "application/pdf")

    const attachment = await completeDirectUpload(ctx, {
      documentId: document.id,
      uploadId: prepared.uploadId,
      fileName: "ลับ.pdf",
    })

    expect(attachment.isEncrypted).toBe(true)
    const stored = new Uint8Array(await readAll(await storage.get(attachment.storageKey)))
    expect(stored).not.toEqual(PDF_BYTES)
  })

  it("ขอ URL ของไฟล์ใหญ่เกินเพดาน → ถูกปฏิเสธก่อนออก URL", async () => {
    const document = await newDocument()

    await expect(
      prepareDirectUpload(ctx, {
        documentId: document.id,
        fileName: "ใหญ่.pdf",
        mimeType: "application/pdf",
        sizeBytes: 500 * 1024 * 1024,
      }),
    ).rejects.toThrow(/ใหญ่เกิน/)
  })

  it("ผู้ที่ชั้นความลับไม่พอขอ URL ของเอกสารลับไม่ได้", async () => {
    const document = await newDocument(3)

    await expect(
      prepareDirectUpload(
        { ...ctx, clearanceLevel: 1 },
        {
          documentId: document.id,
          fileName: "a.pdf",
          mimeType: "application/pdf",
          sizeBytes: PDF_BYTES.byteLength,
        },
      ),
    ).rejects.toThrow(/ชั้นความลับ/)
  })
})
