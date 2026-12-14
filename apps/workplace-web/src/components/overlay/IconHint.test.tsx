// IconHint 판정 — 터치 팝오버가 label(또는 srLabel, WP-2836)을 이름으로 가진 대화상자로 열리는지(WP-2075).
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { IconHint } from '@/components/overlay/IconHint'
import { iconHintTriggerName, nameRepeatsText } from '@/components/overlay/iconHintTriggerName'

// 포인터 종류를 테스트마다 바꾼다.
const coarse = vi.hoisted(() => ({ value: true }))
vi.mock('@/hooks/useIsCoarsePointer', () => ({ useIsCoarsePointer: () => coarse.value }))

describe('IconHint', () => {
  beforeEach(() => {
    coarse.value = true
  })

  it('터치에서 누르면 이름이 label 인 대화상자로 열린다', async () => {
    render(
      <IconHint label="연결됨" detail={<span>3분 전</span>} data-testid="hint">
        <svg aria-label="상태" />
      </IconHint>,
    )
    await userEvent.click(screen.getByTestId('hint'))
    // detail 은 이름에 섞이지 않는다.
    expect(screen.getByRole('dialog', { name: '연결됨' })).toHaveAccessibleName('연결됨')
  })

  it('srLabel 을 주면 터치 팝오버 대화상자 이름은 그것이고 label 은 본문으로 보인다 (WP-2836)', async () => {
    // 긴 설명을 label 로 줄 때 — 대화상자 이름이 짧은 이름이라 설명이 이름으로 한 번 더 읽히지 않는다.
    render(
      <IconHint label="이 실행 환경에는 metrics-server 가 없어요" srLabel="사용량을 잴 수 없는 이유" data-testid="hint">
        <svg role="img" aria-label="사용량을 잴 수 없는 이유" />
      </IconHint>,
    )
    await userEvent.click(screen.getByTestId('hint'))
    const dialog = screen.getByRole('dialog', { name: '사용량을 잴 수 없는 이유' })
    expect(dialog).toHaveTextContent('이 실행 환경에는 metrics-server 가 없어요')
  })

  it('정밀 포인터에서는 눌러도 팝오버 대화상자가 아니라 포커스 받는 툴팁 트리거다', async () => {
    coarse.value = false
    render(
      <IconHint label="연결됨" data-testid="hint">
        <svg aria-label="상태" />
      </IconHint>,
    )
    const trigger = screen.getByTestId('hint')
    // 팝오버는 눌러야 열리므로 눌러 본다 — 터치 분기로 잘못 가면 여기서 대화상자가 뜬다.
    await userEvent.click(trigger)
    expect(screen.queryByRole('dialog')).toBeNull()
    // 툴팁 분기는 키보드로 닿게 포커스 받는 span 이다.
    expect(trigger.tagName).toBe('SPAN')
    expect(trigger).toHaveAttribute('tabindex', '0')
    // 포커스 자리가 단추 역할을 가져 보조기기가 이름을 읽는다(WP-2841).
    expect(trigger).toHaveAttribute('role', 'button')
  })

  describe('정밀 포인터의 트리거 이름·설명 (WP-2841)', () => {
    beforeEach(() => {
      coarse.value = false
    })

    it('정밀 포인터: 아이콘 이름이 label 과 같으면 단추 이름은 그 이름이고 설명은 붙지 않는다', async () => {
      render(
        <IconHint label="연결됨">
          <svg role="img" aria-label="연결됨" />
        </IconHint>,
      )
      const trigger = screen.getByRole('button', { name: '연결됨' })
      await userEvent.tab()
      expect(trigger).toHaveFocus()
      // 툴팁이 열린 뒤에도 설명이 붙지 않아야 빈 단언이 아니다.
      await screen.findByRole('tooltip')
      expect(trigger).not.toHaveAttribute('aria-describedby')
    })

    it('정밀 포인터: 보이는 글자가 있으면 이름은 글자, label 은 설명이다', async () => {
      render(
        <IconHint label="metrics-server 를 설치하세요">
          <span>사용량 측정 안 됨</span>
        </IconHint>,
      )
      await userEvent.tab()
      expect(screen.getByRole('button', { name: '사용량 측정 안 됨' })).toHaveAccessibleDescription(
        /metrics-server 를 설치하세요/,
      )
    })

    it('정밀 포인터: 내용 이름이 없으면 label 이 이름이 되고 설명은 붙지 않는다', async () => {
      render(
        <IconHint label="도움말">
          <svg aria-hidden="true" />
        </IconHint>,
      )
      const trigger = screen.getByRole('button', { name: '도움말' })
      await userEvent.tab()
      expect(trigger).toHaveFocus()
      await screen.findByRole('tooltip')
      expect(trigger).not.toHaveAttribute('aria-describedby')
    })

    it('정밀 포인터: detail 이 있으면 설명을 남긴다', async () => {
      render(
        <IconHint label="홍길동" detail={<span>3분 전</span>}>
          <svg role="img" aria-label="홍길동" />
        </IconHint>,
      )
      await userEvent.tab()
      await screen.findByRole('tooltip')
      expect(screen.getByRole('button', { name: '홍길동' })).toHaveAccessibleDescription(/3분 전/)
    })

    it('정밀 포인터: 이름 「상태: 검토 중」 이 label 「검토 중」 을 담으면 설명이 붙지 않는다', async () => {
      render(
        <IconHint label="검토 중">
          <svg role="img" aria-label="상태: 검토 중" />
        </IconHint>,
      )
      await userEvent.tab()
      await screen.findByRole('tooltip')
      const trigger = screen.getByRole('button', { name: '상태: 검토 중' })
      expect(trigger).not.toHaveAttribute('aria-describedby')
    })

    it('정밀 포인터: 이름이 label 과 detail 의 글을 모두 담으면 detail 이 있어도 설명이 붙지 않는다', async () => {
      render(
        <IconHint label="김민준" detail={<span>오후 12:47</span>}>
          <svg role="img" aria-label="김민준 오후 12:47에 읽음" />
        </IconHint>,
      )
      await userEvent.tab()
      await screen.findByRole('tooltip')
      const trigger = screen.getByRole('button', { name: '김민준 오후 12:47에 읽음' })
      expect(trigger).not.toHaveAttribute('aria-describedby')
    })

    it('정밀 포인터: 내용 이름이 없고 detail 이 있으면 이름은 label, 설명은 detail 글만이다 (WP-2841 리뷰 후속)', async () => {
      render(
        <IconHint label="도움말" detail={<span>자세한 안내 글</span>}>
          <svg aria-hidden="true" />
        </IconHint>,
      )
      await userEvent.tab()
      await screen.findByRole('tooltip')
      const trigger = screen.getByRole('button', { name: '도움말' })
      // label 을 이름과 설명에서 두 번 읽지 않는다.
      expect(trigger).toHaveAccessibleDescription('자세한 안내 글')
    })

    it('정밀 포인터: 열린 동안 detail 글이 스스로 바뀌면 설명도 따라 바뀐다', async () => {
      function Ticking() {
        const [n, setN] = useState(3)
        return (
          <button type="button" onClick={() => setN(4)}>
            {n}분 전
          </button>
        )
      }
      render(
        <IconHint label="홍길동" detail={<Ticking />}>
          <svg role="img" aria-label="홍길동" />
        </IconHint>,
      )
      await userEvent.tab()
      await screen.findByRole('tooltip')
      const trigger = screen.getByRole('button', { name: '홍길동' })
      expect(trigger).toHaveAccessibleDescription('3분 전')
      act(() => screen.getByRole('button', { name: '3분 전' }).click())
      expect(trigger).toHaveAccessibleDescription('4분 전')
    })

    it('정밀 포인터: 이름이 label 만 담으면 설명은 detail 글만이다', async () => {
      render(
        <IconHint label="홍길동" detail={<span>3분 전</span>}>
          <svg role="img" aria-label="홍길동" />
        </IconHint>,
      )
      await userEvent.tab()
      await screen.findByRole('tooltip')
      expect(screen.getByRole('button', { name: '홍길동' })).toHaveAccessibleDescription('3분 전')
    })

    it('정밀 포인터: 이름에 없는 정보가 툴팁에 있으면 설명을 남긴다', async () => {
      render(
        <IconHint label="김민준, 이서연" detail={<span>오후 12:47</span>}>
          <svg role="img" aria-label="그 밖에 2명이 읽음" />
        </IconHint>,
      )
      await userEvent.tab()
      await screen.findByRole('tooltip')
      expect(screen.getByRole('button', { name: '그 밖에 2명이 읽음' })).toHaveAccessibleDescription(/김민준, 이서연/)
    })
  })

  it('iconHintTriggerName: aria-hidden 은 건너뛰고 sr-only 글자는 이름에 넣으며 요소 경계에 공백을 둔다', () => {
    const el = document.createElement('div')
    el.innerHTML =
      '<span>+3<span class="sr-only">사이클 3개 더: A, B</span><svg aria-hidden="true"><title>x</title></svg></span>'
    expect(iconHintTriggerName(el.firstElementChild!)).toBe('+3 사이클 3개 더: A, B')
  })

  it('iconHintTriggerName: hidden 속성 요소는 건너뛰고 img 는 alt 를 쓴다', () => {
    const el = document.createElement('div')
    el.innerHTML = '<span><img alt="검토 중" /><span hidden>숨은 글</span></span>'
    expect(iconHintTriggerName(el.firstElementChild!)).toBe('검토 중')
  })

  it('nameRepeatsText: 낱말 단위로 담을 때만 참이다 — 다른 낱말의 일부는 거짓', () => {
    expect(nameRepeatsText('연결됨', '연결됨')).toBe(true)
    expect(nameRepeatsText('상태: 검토 중', '검토 중')).toBe(true)
    // 한글 조사가 바로 붙는 것은 같은 낱말로 본다.
    expect(nameRepeatsText('김민준 오후 12:47에 읽음', '김민준 오후 12:47')).toBe(true)
    // 앞 글자가 붙은 다른 낱말(미완료)·숫자의 일부(10)는 되풀이가 아니다.
    expect(nameRepeatsText('상태: 미완료', '완료')).toBe(false)
    // 뒤에 붙은 한글은 알려진 조사(뒤가 다시 경계)일 때만 경계다 (WP-2841 리뷰 후속)
    expect(nameRepeatsText('상태: 완료되지 않음', '완료')).toBe(false)
    expect(nameRepeatsText('검토 중으로 바뀜', '검토 중')).toBe(true)
    expect(nameRepeatsText('김민준에게 보냄', '김민준')).toBe(true)
    expect(nameRepeatsText('김민준이다', '김민준')).toBe(false)
    expect(nameRepeatsText('김민준님 오후 12:47에 읽음', '김민준')).toBe(true)
    expect(nameRepeatsText('김민준에게는 보임', '김민준')).toBe(true)
    expect(nameRepeatsText('완료가 아님', '완료')).toBe(false)
    expect(nameRepeatsText('완료를 기다림', '완료')).toBe(false)
    expect(nameRepeatsText('10명 읽음', '1')).toBe(false)
    expect(nameRepeatsText('사용량 측정 안 됨', 'metrics-server 를 설치하세요')).toBe(false)
    expect(nameRepeatsText('아무 이름', '')).toBe(false)
  })

  it('정밀 포인터: detail 이 있어도 툴팁 글을 재는 숨은 사본을 body 에 그리지 않는다 (WP-2841 리뷰 후속)', () => {
    coarse.value = false
    render(
      <IconHint label="김민준" detail={<span data-testid="read-at">오후 12:47</span>}>
        <svg role="img" aria-label="김민준" />
      </IconHint>,
    )
    // 닫힌 동안에는 툴팁 내용이 어디에도 그려지지 않는다 — 많이 그려지는 읽음 표시의 DOM·testid 가 늘지 않게.
    expect(document.body.querySelectorAll('span[hidden]')).toHaveLength(0)
    expect(screen.queryByTestId('read-at')).toBeNull()
  })

  it('정밀 포인터에서 srLabel 을 주면 포커스로 툴팁이 열려도 같은 짧은 이름을 설명으로 다시 내지 않는다 (WP-2836 리뷰 후속)', async () => {
    coarse.value = false
    render(
      <IconHint label="이 실행 환경에는 metrics-server 가 없어요" srLabel="사용량을 잴 수 없는 이유" data-testid="hint">
        <svg role="img" aria-label="사용량을 잴 수 없는 이유" />
      </IconHint>,
    )
    const trigger = screen.getByTestId('hint')
    await userEvent.tab()
    expect(trigger).toHaveFocus()
    // 툴팁이 열린 뒤에 봐야 빈 단언이 아니다(Radix 는 열렸을 때만 aria-describedby 를 준다).
    expect(await screen.findByRole('tooltip')).toHaveTextContent('사용량을 잴 수 없는 이유')
    expect(trigger).not.toHaveAttribute('aria-describedby')
  })

  it('정밀 포인터에서 srLabel 이 없으면 툴팁 설명을 그대로 둔다', async () => {
    coarse.value = false
    render(
      <IconHint label="연결됨" data-testid="hint">
        <svg aria-label="상태" />
      </IconHint>,
    )
    await userEvent.tab()
    await screen.findByRole('tooltip')
    expect(screen.getByTestId('hint')).toHaveAccessibleDescription(/연결됨/)
  })
})
