// 테스트 공용 — 목록 줄의 「<이름> 삭제」 단추와 확인 창(DeleteConfirmDialog)을 키보드만으로 거치는 도우미(WP-3664).
import { screen, waitFor, within } from '@testing-library/react'
import { expect } from 'vitest'

import type { ScreenUser } from './renderScreen'

/** 키보드만으로 지운다. 「삭제」 단추에서 Enter → 확인 창의 「삭제」에서 Enter. 줄이 빠지는 것은 기다리지 않는다. */
export async function deleteByKeyboard(user: ScreenUser, name: string) {
  ;(await screen.findByRole('button', { name: `${name} 삭제` })).focus()
  await user.keyboard('{Enter}')
  const alert = await screen.findByRole('alertdialog')
  within(alert).getByRole('button', { name: '삭제' }).focus()
  await user.keyboard('{Enter}')
}

/** 그 줄(의 「삭제」 단추)이 목록에서 빠질 때까지 기다린다. */
export const waitForDeleted = (name: string) =>
  waitFor(() => expect(screen.queryByRole('button', { name: `${name} 삭제` })).not.toBeInTheDocument())
