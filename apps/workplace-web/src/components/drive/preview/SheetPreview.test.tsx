// 엑셀 미리 보기 — 같은 파일의 새 내용이 와도 보던 표를 잃지 않는지(WP-3355 리뷰 후속). 실제 SheetJS 로 만든 파일을 읽는다.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, test } from 'vitest'
import * as XLSX from 'xlsx'

import { SheetPreview } from './SheetPreview'

/** 시트마다 이름을 첫 칸에 넣은 xlsx. */
function book(names: string[]): ArrayBuffer {
  const wb = XLSX.utils.book_new()
  for (const name of names) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[`${name} 내용`]]), name)
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer
}

test('보던 시트가 없어진 새 내용이 오면 마지막 시트를 보인다', async () => {
  const { rerender } = render(<SheetPreview buffer={book(['가', '나', '다'])} />)
  fireEvent.click(await screen.findByRole('button', { name: '다' }))
  expect(screen.getByRole('cell')).toHaveTextContent('다 내용')
  rerender(<SheetPreview buffer={book(['가', '나'])} />)
  await waitFor(() => expect(screen.getByRole('cell')).toHaveTextContent('나 내용'))
})

test('새 내용을 읽지 못하면 보던 표를 두고, 다음에 읽을 수 있으면 바꾼다', async () => {
  const { rerender } = render(<SheetPreview buffer={book(['가'])} />)
  await screen.findByRole('cell')
  // ZIP 머리만 있는 잘린 파일.
  rerender(<SheetPreview buffer={new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]).buffer} />)
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(screen.getByRole('cell')).toHaveTextContent('가 내용')
  rerender(<SheetPreview buffer={book(['새'])} />)
  await waitFor(() => expect(screen.getByRole('cell')).toHaveTextContent('새 내용'))
})
