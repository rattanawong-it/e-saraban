import { startTransition, type FormEvent } from "react"

/**
 * ส่งฟอร์มโดยไม่ให้ React ล้างค่าที่ผู้ใช้เลือกไว้
 *
 * React 19 สั่ง form.reset() หลัง `<form action>` ทำงานเสร็จ ช่องติ๊กและ <select> จึงเด้งกลับ
 * เป็นค่าตอนเปิดหน้า ทั้งที่เพิ่งบันทึกค่าใหม่ไป — กดบันทึกซ้ำแล้วค่าเก่าจะทับค่าใหม่เงียบ ๆ
 *
 * ใช้กับฟอร์มที่ยังเปิดค้างให้แก้ต่อหลังบันทึก · ใส่คู่กับ `action` เดิม ไม่ใช่แทนกัน
 * เพื่อให้ฟอร์มยังส่งได้ตอนที่ JavaScript ยังโหลดไม่เสร็จ
 */
export function submitKeepingValues(formAction: (formData: FormData) => void) {
  return (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const formData = new FormData(event.currentTarget)
    startTransition(() => formAction(formData))
  }
}
