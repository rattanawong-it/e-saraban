"use client"

import * as React from "react"
import { Eye, EyeOff, Lock } from "lucide-react"

import { PASSWORD_INPUT } from "@/constants"
import { Input, InputShell } from "@/components/ui/field"

/**
 * ช่องรหัสผ่านพร้อมปุ่มเปิด/ปิดการแสดงรหัส — ใช้ตัวนี้กับทุกช่องรหัสผ่านในระบบ
 *
 * แต่ละช่องเปิด/ปิดแยกกัน และเริ่มต้นแบบซ่อนเสมอ · `label` ต้องเป็นชื่อช่องเดียวกับ <Label>
 * เพราะหน้าเปลี่ยนรหัสผ่านมีปุ่มสามปุ่ม โปรแกรมอ่านหน้าจอต้องแยกออกว่าปุ่มไหนของช่องไหน
 */
export function PasswordInput({
  label,
  invalid,
  ...props
}: Omit<React.ComponentProps<"input">, "type"> & { label: string; invalid?: boolean }) {
  const [visible, setVisible] = React.useState(false)
  const Icon = visible ? EyeOff : Eye

  return (
    <InputShell invalid={invalid}>
      <Lock className="size-[17px] shrink-0 text-text-subtle" aria-hidden />
      <Input {...props} type={visible ? "text" : "password"} />
      {/* type="button" ห้ามถอด — ค่าปริยายคือ submit กดดูรหัสแล้วฟอร์มจะถูกส่งทันที */}
      <button
        type="button"
        onClick={() => setVisible((value) => !value)}
        className="-m-1.5 flex shrink-0 cursor-pointer rounded-md p-1.5 text-text-subtle hover:text-text-medium focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
        aria-label={visible ? PASSWORD_INPUT.hide(label) : PASSWORD_INPUT.show(label)}
      >
        <Icon className="size-[18px]" aria-hidden />
      </button>
    </InputShell>
  )
}
