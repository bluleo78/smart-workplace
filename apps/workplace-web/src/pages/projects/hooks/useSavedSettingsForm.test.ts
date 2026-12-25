// @vitest-environment jsdom
// 설정 폼을 저장된 값으로 맞추는 때(WP-3590) — 저장된 값을 다시 받으면 두고, 다른 값을 받으면 맞춘다.
import { act, renderHook } from '@testing-library/react'
import type { FormEvent } from 'react'
import { useForm } from 'react-hook-form'
import { expect, test } from 'vitest'

import { useSavedSettingsForm } from './useSavedSettingsForm'

const submitEvent = () => new Event('submit') as unknown as FormEvent<HTMLFormElement>

test('저장된 값을 다시 받을 때는 그사이 쓴 글을 두고, 다른 값을 받으면 맞춘다', async () => {
  const { result, rerender } = renderHook(({ name }) => {
    const form = useForm<{ name: string }>()
    // 서버가 앞뒤 공백을 다듬어 돌려준다.
    const submit = useSavedSettingsForm(form, { name }, async (data) => ({ name: data.name.trim() }))
    return { form, submit }
  }, { initialProps: { name: '처음' } })
  const { form } = result.current
  expect(form.getValues('name')).toBe('처음')

  act(() => form.setValue('name', ' 저장 '))
  await act(() => result.current.submit(submitEvent()))
  expect(form.getValues('name')).toBe('저장')

  act(() => form.setValue('name', '저장 더 쓴 글'))
  rerender({ name: '저장' })
  expect(form.getValues('name')).toBe('저장 더 쓴 글')

  // 다른 사람이 바꾼 값은 맞춘다.
  rerender({ name: '남이 바꿈' })
  expect(form.getValues('name')).toBe('남이 바꿈')
})
