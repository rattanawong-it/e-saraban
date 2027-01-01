import "server-only"

import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from "@aws-sdk/client-s3"
import { getSignedUrl } from "@aws-sdk/s3-request-presigner"
import { Readable } from "node:stream"

import type { StorageAdapter, StorageKey } from "./types"

// ที่เก็บไฟล์แนบบน Cloudflare R2 (มติแทน D13 · 1 ม.ค. 2570 — ขึ้น Vercel ซึ่งไม่มีดิสก์ถาวร)
//
// R2 พูด S3 API จึงใช้ SDK ของ AWS ตรง ๆ · กติกาเดียวกับ LocalFsStorage ทุกข้อ:
//   - key เป็น UUID เท่านั้น — ตรวจด้วย regex เดียวกัน กันใครส่ง key แปลก ๆ มาอ่านไฟล์อื่นใน bucket
//   - adapter รับ-ส่ง byte ดิบ ไม่รู้เรื่องการเข้ารหัส (อยู่ที่ src/lib/crypto/)
//   - bucket ต้องเป็น private · ไม่มี URL ตรงถึงไฟล์ ทุกการเปิดต้องผ่าน openAttachment()
//     ที่ตรวจสิทธิ์ + เขียน audit (spec §8.3)
//
// วาง object ไว้ใต้ prefix `attachments/` แตกชั้นด้วยสองตัวอักษรแรกแบบเดียวกับบนดิสก์
// เผื่อ bucket เดียวกันมีของอย่างอื่นในอนาคต (เช่น `incoming/` ของการอัปโหลดผ่าน presigned URL)

/** UUID เท่านั้น — ไม่มีจุด ไม่มี slash จึงออกนอก prefix ไม่ได้ */
const SAFE_KEY = /^[0-9a-fA-F-]{36}$/

const PREFIX = "attachments"

/** ที่พักไฟล์ที่เบราว์เซอร์ PUT ตรงเข้ามา ก่อน server ตรวจและเข้ารหัส — ตั้ง lifecycle ลบทิ้งใน 1 วัน */
const INCOMING_PREFIX = "incoming"

/** อายุของ presigned URL — พอให้อัปไฟล์ 50MB บนเน็ตช้าได้ แต่ไม่นานจนลิงก์หลุดไปใช้ต่อได้ */
const UPLOAD_URL_TTL_SECONDS = 10 * 60

/** ไฟล์ที่พักไว้ใหญ่เกินเพดาน — แยกชนิดไว้ให้ service แปลเป็นข้อความที่ผู้ใช้เข้าใจ */
export class IncomingTooLargeError extends Error {
  constructor() {
    super("ไฟล์ที่พักไว้ใหญ่เกินเพดาน")
    this.name = "IncomingTooLargeError"
  }
}

export interface IncomingUpload {
  bytes: Uint8Array
  /** Content-Type ที่ถูกเซ็นไว้ใน URL ตอนขอ — เบราว์เซอร์เปลี่ยนไม่ได้ */
  contentType: string
}

export interface R2Config {
  accountId: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
}

/** อ่านค่าจาก env · คืน null ถ้าไม่ได้ตั้ง R2 ไว้เลย · โยน error ถ้าตั้งไว้ไม่ครบ */
export function readR2Config(
  env: Record<string, string | undefined> = process.env,
): R2Config | null {
  const values = {
    accountId: env.R2_ACCOUNT_ID?.trim() ?? "",
    bucket: env.R2_BUCKET?.trim() ?? "",
    accessKeyId: env.R2_ACCESS_KEY_ID?.trim() ?? "",
    secretAccessKey: env.R2_SECRET_ACCESS_KEY?.trim() ?? "",
  }

  const missing = Object.entries(values)
    .filter(([, value]) => value === "")
    .map(([name]) => name)

  if (missing.length === 4) return null

  // ตั้งไว้บางตัว = ตั้งผิด · ถ้าปล่อยให้ตกไปใช้ดิสก์เงียบ ๆ ไฟล์จะหายเมื่อ instance ของ Vercel ถูกปิด
  if (missing.length > 0) {
    throw new Error(`ตั้งค่า R2 ไม่ครบ — ขาด ${missing.join(", ")} (ดู .env.example)`)
  }

  return values
}

export class R2Storage implements StorageAdapter {
  private readonly client: S3Client
  private readonly bucket: string

  constructor(config: R2Config) {
    this.bucket = config.bucket
    this.client = new S3Client({
      // R2 ไม่มี region แบบ AWS — ต้องเป็น "auto" เสมอ
      region: "auto",
      // บังคับ path-style (https://<account>.r2.cloudflarestorage.com/<bucket>/...) ให้ presigned URL
      // อยู่ origin เดียวตายตัว — CSP connect-src ใน src/proxy.ts อนุญาตแค่ origin นี้
      forcePathStyle: true,
      endpoint: `https://${config.accountId}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    })
  }

  async put(key: StorageKey, data: Readable | Uint8Array): Promise<{ bytesWritten: number }> {
    // PutObject ต้องรู้ความยาวล่วงหน้า · ผู้เรียกทุกที่ส่ง Uint8Array อยู่แล้ว
    // (ไฟล์ผ่านการตรวจ magic bytes และเข้ารหัสทั้งก้อนมาก่อน) stream จึงเก็บเป็นก้อนก่อนส่ง
    const body = data instanceof Uint8Array ? data : await readAll(data)

    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: this.resolve(key),
        Body: body,
        ContentLength: body.byteLength,
        ContentType: "application/octet-stream",
      }),
    )

    // ถามขนาดจาก R2 อีกที แทนการเชื่อ body.byteLength — ใช้กระทบยอดแบบเดียวกับ stat() บนดิสก์
    const head = await this.client.send(
      new HeadObjectCommand({ Bucket: this.bucket, Key: this.resolve(key) }),
    )

    return { bytesWritten: head.ContentLength ?? 0 }
  }

  async get(key: StorageKey): Promise<Readable> {
    try {
      const result = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: this.resolve(key) }),
      )

      // บน Node ตัว Body เป็น IncomingMessage ซึ่งเป็น Readable อยู่แล้ว — ส่งต่อเป็น stream
      // ห้ามโหลดทั้งก้อน เพราะไฟล์แนบใหญ่ได้ถึง 50MB
      if (result.Body instanceof Readable) return result.Body

      throw new Error(`R2 ส่ง body กลับมาในรูปที่ไม่รองรับ (key=${key})`)
    } catch (error) {
      if (isNotFound(error)) throw new Error(`ไม่พบไฟล์แนบในที่เก็บ (key=${key})`)
      throw error
    }
  }

  async exists(key: StorageKey): Promise<boolean> {
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: this.resolve(key) }))
      return true
    } catch (error) {
      if (isNotFound(error)) return false
      throw error
    }
  }

  async delete(key: StorageKey): Promise<void> {
    // S3 ตอบสำเร็จแม้ไม่มี object อยู่ — ตรงกับ rm({ force: true }) ของ LocalFsStorage
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: this.resolve(key) }))
  }

  // ── อัปโหลดตรงจากเบราว์เซอร์ (ไม่ผ่าน function ที่รับ body ได้แค่ 4.5MB บน Vercel) ──────
  //
  // key ของที่พักผูกกับ **ผู้อัปโหลดและเอกสาร** — server ประกอบเองจาก ctx ทุกครั้ง ไม่รับ key
  // จาก client · คนอื่นจึงเอาไฟล์ที่ตัวเองไม่ได้อัปมาผูกเข้าเอกสารไม่ได้ แม้จะรู้ uploadId

  incomingKey(userId: string, documentId: string, uploadId: string): string {
    for (const part of [userId, documentId, uploadId]) {
      if (!SAFE_KEY.test(part)) throw new Error(`ส่วนประกอบของ key ไม่ใช่ UUID: ${part}`)
    }

    return `${INCOMING_PREFIX}/${userId}/${documentId}/${uploadId}`
  }

  /**
   * URL ให้เบราว์เซอร์ PUT ไฟล์ตรงเข้า R2
   *
   * เซ็นทั้ง Content-Type และ Content-Length ลงไปใน URL — เบราว์เซอร์ส่งไฟล์คนละขนาดหรือ
   * คนละชนิดกับที่ขอไว้ R2 จะปฏิเสธ (SignatureDoesNotMatch) เพดานขนาดที่ตรวจตอนขอจึงบังคับใช้จริง
   */
  async createIncomingUploadUrl(
    key: string,
    options: { contentType: string; contentLength: number },
  ): Promise<string> {
    return getSignedUrl(
      this.client,
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: options.contentType,
        ContentLength: options.contentLength,
      }),
      {
        expiresIn: UPLOAD_URL_TTL_SECONDS,
        signableHeaders: new Set(["content-type", "content-length"]),
      },
    )
  }

  /** อ่านไฟล์ที่พักไว้ทั้งก้อน · ตรวจขนาดจาก HEAD ก่อน จะได้ไม่ดึงไฟล์ใหญ่เกินเพดานขึ้น memory */
  async readIncoming(key: string, maxBytes: number): Promise<IncomingUpload | null> {
    let head
    try {
      head = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }))
    } catch (error) {
      if (isNotFound(error)) return null
      throw error
    }

    if ((head.ContentLength ?? 0) > maxBytes) throw new IncomingTooLargeError()

    const result = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }))
    if (!(result.Body instanceof Readable)) {
      throw new Error("R2 ส่ง body ของไฟล์ที่พักไว้กลับมาในรูปที่ไม่รองรับ")
    }

    return {
      bytes: await readAll(result.Body),
      contentType: head.ContentType ?? "application/octet-stream",
    }
  }

  async deleteIncoming(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }))
  }

  private resolve(key: StorageKey): string {
    if (!SAFE_KEY.test(key)) {
      throw new Error(`storage key ไม่ถูกรูปแบบ (ต้องเป็น UUID เท่านั้น): ${key}`)
    }

    return `${PREFIX}/${key.slice(0, 2)}/${key}`
  }
}

function isNotFound(error: unknown): boolean {
  if (!(error instanceof S3ServiceException)) return false
  // HeadObject ไม่มี body ให้อ่านชื่อ error จึงเหลือแค่ status 404
  return (
    error.name === "NoSuchKey" ||
    error.name === "NotFound" ||
    error.$metadata.httpStatusCode === 404
  )
}

async function readAll(stream: Readable): Promise<Uint8Array> {
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks)
}
