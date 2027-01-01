"use server"

import { revalidatePath } from "next/cache"
import { z } from "zod"

import { AUDIT_ENTITY_TYPES } from "@/lib/audit"

import {
  completeDirectUpload,
  deleteAttachment,
  prepareDirectUpload,
  uploadAttachment,
  type PrepareDirectUploadResult,
} from "../services/attachment.service"
import { requireSession } from "../session"
import { readOptionalString, readString, toActionError } from "./helpers"
import { errorState, successState, type ActionState } from "./types"

// อัปโหลด/ลบไฟล์แนบ — ตรวจ auth → อ่านไฟล์ → เรียก service → revalidate
//
// ⚠️ ขนาดสูงสุดของ Server Action ตั้งไว้ที่ 52MB ใน next.config.ts เพื่อรับไฟล์ 50MB ตาม §8.3
// ถ้าเกิน Next จะปฏิเสธตั้งแต่ก่อนเข้ามาถึงที่นี่ ผู้ใช้จะเห็นเป็น error ของเบราว์เซอร์
// ⚠️ บน Vercel function รับ body ได้แค่ 4.5MB — action นี้ใช้เฉพาะตอนเก็บไฟล์บนดิสก์ (dev/CI)
// เมื่อตั้ง R2 ไว้ UI จะใช้ requestAttachmentUploadAction + completeAttachmentUploadAction แทน

export async function uploadAttachmentAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSession()

  const documentId = readString(formData, "documentId")
  const file = formData.get("file")

  if (!(file instanceof File) || file.size === 0) {
    return errorState("กรุณาเลือกไฟล์ที่ต้องการแนบ")
  }

  try {
    await uploadAttachment(session.ctx, {
      documentId,
      fileName: file.name,
      mimeType: file.type,
      bytes: new Uint8Array(await file.arrayBuffer()),
      note: readOptionalString(formData, "note"),
    })
  } catch (error) {
    return toActionError(error, {
      ctx: session.ctx,
      action: "attachment.upload",
      entityType: AUDIT_ENTITY_TYPES.ATTACHMENT,
      entityId: documentId,
    })
  }

  revalidatePath(`/documents/${documentId}`)
  return successState(`แนบไฟล์ "${file.name}" เรียบร้อยแล้ว`)
}

// ── อัปโหลดตรงเข้า R2 (บน Vercel) ─────────────────────────────────────────────
// สองขั้นนี้เรียกจากโค้ดฝั่ง client ใน attachment-panel ไม่ใช่จาก <form> ตรง ๆ
// เพราะต้อง PUT ไฟล์เข้า R2 ตรงกลางระหว่างสองขั้น · ตัวไฟล์ไม่ผ่าน function เลย

const prepareSchema = z.object({
  documentId: z.uuid(),
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.string().min(1).max(255),
  sizeBytes: z.number().int().positive(),
})

export async function requestAttachmentUploadAction(
  input: z.input<typeof prepareSchema>,
): Promise<ActionState<PrepareDirectUploadResult>> {
  const session = await requireSession()

  const parsed = prepareSchema.safeParse(input)
  if (!parsed.success) return errorState("ข้อมูลไฟล์ไม่ถูกต้อง")

  try {
    return successState(undefined, await prepareDirectUpload(session.ctx, parsed.data))
  } catch (error) {
    return toActionError(error, {
      ctx: session.ctx,
      action: "attachment.upload",
      entityType: AUDIT_ENTITY_TYPES.ATTACHMENT,
      entityId: parsed.data.documentId,
    })
  }
}

const completeSchema = z.object({
  documentId: z.uuid(),
  uploadId: z.uuid(),
  fileName: z.string().trim().min(1).max(255),
  note: z.string().trim().max(1000).optional(),
})

export async function completeAttachmentUploadAction(
  input: z.input<typeof completeSchema>,
): Promise<ActionState> {
  const session = await requireSession()

  const parsed = completeSchema.safeParse(input)
  if (!parsed.success) return errorState("ข้อมูลการอัปโหลดไม่ถูกต้อง")

  try {
    await completeDirectUpload(session.ctx, parsed.data)
  } catch (error) {
    return toActionError(error, {
      ctx: session.ctx,
      action: "attachment.upload",
      entityType: AUDIT_ENTITY_TYPES.ATTACHMENT,
      entityId: parsed.data.documentId,
    })
  }

  revalidatePath(`/documents/${parsed.data.documentId}`)
  return successState(`แนบไฟล์ "${parsed.data.fileName}" เรียบร้อยแล้ว`)
}

export async function deleteAttachmentAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSession()

  const attachmentId = readString(formData, "attachmentId")
  const documentId = readString(formData, "documentId")

  try {
    await deleteAttachment(session.ctx, attachmentId, readOptionalString(formData, "note"))
  } catch (error) {
    return toActionError(error, {
      ctx: session.ctx,
      action: "attachment.delete",
      entityType: AUDIT_ENTITY_TYPES.ATTACHMENT,
      entityId: attachmentId,
    })
  }

  revalidatePath(`/documents/${documentId}`)
  return successState("ลบไฟล์แนบแล้ว")
}
