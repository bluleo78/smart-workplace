// 결재 문서의 양식 칸 값 표(WP-3194) — 양식의 칸 순서대로 라벨과 값. 값은 formatFieldValue 가 문구로 바꾼다(어긋난 값도 예외 없이).
import { formatFieldValue } from '@/lib/approval/display'
import type { ApprovalDocument } from '@/types/approval'

export function ApprovalFieldTable({ doc, userName }: { doc: ApprovalDocument; userName: (id: number) => string | undefined }) {
  if (doc.fields.length === 0) return null
  return (
    <table aria-label="입력 칸" className="w-full border-collapse text-sm">
      <tbody>
        {doc.fields.map((f) => (
          <tr key={f.key} className="border-b">
            <th scope="row" className="w-32 bg-muted px-3 py-2 text-left text-xs font-medium text-muted-foreground">
              {f.label}
            </th>
            {/* 여러 줄 글(TEXTAREA)의 줄바꿈을 살린다. */}
            <td className="px-3 py-2 break-words whitespace-pre-wrap">{formatFieldValue(f, doc.fieldValues[f.key], userName)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
