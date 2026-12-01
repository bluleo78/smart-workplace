// run-home-priority-classify 유닛 테스트 — LLM 호출은 runText 목으로 대체.
import { describe, it, expect, vi } from 'vitest'
import * as messagingAi from './run-messaging-ai.js'
import { runHomePriorityClassify, parsePriorityClassifyJson } from './run-home-priority-classify.js'
import type { RunAgentDeps } from './run-agent.js'

const mockDeps = {} as RunAgentDeps

// runText 목 — 실제 LLM 호출 없이 텍스트 반환 제어.
vi.mock('./run-messaging-ai.js', async (importOriginal) => {
  const original = await importOriginal<typeof messagingAi>()
  return { ...original, runText: vi.fn() }
})

const baseInput = {
  assistantAgentId: 1,
  model: 'claude-sonnet-4-6',
  maxTurns: 4,
  timeoutMs: 30000,
}

describe('runHomePriorityClassify', () => {
  it('항목이 없으면 LLM 호출 없이 빈 결과 반환', async () => {
    const result = await runHomePriorityClassify({ ...baseInput, items: [] }, mockDeps)
    expect(result.results).toEqual([])
    expect(messagingAi.runText).not.toHaveBeenCalled()
  })

  it('정상 JSON 파싱 → 결과 반환', async () => {
    vi.mocked(messagingAi.runText).mockResolvedValue(
      '{"results":[{"sourceType":"ISSUE_DUE","sourceId":"1","importanceScore":80,"urgencyScore":90,"reason":"고객 마감"}]}',
    )
    const result = await runHomePriorityClassify(
      { ...baseInput, items: [{ sourceType: 'ISSUE_DUE', sourceId: '1', title: '이슈 A', context: '마감 오늘' }] },
      mockDeps,
    )
    expect(result.results).toEqual([
      { sourceType: 'ISSUE_DUE', sourceId: '1', importanceScore: 80, urgencyScore: 90, reason: '고객 마감' },
    ])
  })

  it('JSON 파싱 실패 시 빈 결과 폴백', async () => {
    vi.mocked(messagingAi.runText).mockResolvedValue('죄송합니다, 판단할 수 없습니다.')
    const result = await runHomePriorityClassify(
      { ...baseInput, items: [{ sourceType: 'ISSUE_DUE', sourceId: '1', title: '이슈 A', context: '' }] },
      mockDeps,
    )
    expect(result.results).toEqual([])
  })

  it('Zod 검증 실패(점수 범위 밖) 시 빈 결과 폴백', async () => {
    vi.mocked(messagingAi.runText).mockResolvedValue(
      '{"results":[{"sourceType":"ISSUE_DUE","sourceId":"1","importanceScore":200,"urgencyScore":90,"reason":"x"}]}',
    )
    const result = await runHomePriorityClassify(
      { ...baseInput, items: [{ sourceType: 'ISSUE_DUE', sourceId: '1', title: '이슈 A', context: '' }] },
      mockDeps,
    )
    expect(result.results).toEqual([])
  })

  it('sourceType 누락 시 Zod 검증 실패 → 빈 결과 폴백(C1: sourceId 단독으로는 소스 구분 불가)', async () => {
    vi.mocked(messagingAi.runText).mockResolvedValue(
      '{"results":[{"sourceId":"1","importanceScore":80,"urgencyScore":90,"reason":"고객 마감"}]}',
    )
    const result = await runHomePriorityClassify(
      { ...baseInput, items: [{ sourceType: 'ISSUE_DUE', sourceId: '1', title: '이슈 A', context: '' }] },
      mockDeps,
    )
    expect(result.results).toEqual([])
  })
})

describe('parsePriorityClassifyJson', () => {
  it('코드펜스가 섞여도 JSON 추출', () => {
    const text =
      '```json\n{"results":[{"sourceType":"MENTION","sourceId":"2","importanceScore":10,"urgencyScore":20,"reason":"낮음"}]}\n```'
    expect(parsePriorityClassifyJson(text)).toEqual({
      results: [{ sourceType: 'MENTION', sourceId: '2', importanceScore: 10, urgencyScore: 20, reason: '낮음' }],
    })
  })
})

describe('parsePriorityClassifyJson — 이어 붙은 출력 (WP-2105)', () => {
  it('객체가 이어 붙으면 첫 객체를 읽는다(경고 없이)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(parsePriorityClassifyJson('{"results":[]}{"results":[{"sourceType":"ISSUE","sourceId":"1","importanceScore":1,"urgencyScore":2,"reason":"r"}]}')).toEqual({ results: [] });
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
  it('결과 객체 뒤에 잡설 } 가 붙어도 읽는다', () => {
    const o = '{"results":[{"sourceType":"ISSUE","sourceId":"1","importanceScore":1,"urgencyScore":2,"reason":"r"}]}';
    expect(parsePriorityClassifyJson(o + ' 끝}').results).toHaveLength(1);
  });
  it('잘려서 짝 없는 바깥 객체 안의 중첩 객체는 읽지 않고 빈 결과', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const inner = '{"sourceType":"ISSUE","sourceId":"1","importanceScore":1,"urgencyScore":2,"reason":"r"}';
    expect(parsePriorityClassifyJson(`{"results":[${inner}],"x":{"a":1}`)).toEqual({ results: [] });
    expect(warn).toHaveBeenCalledWith('[home-priority-classify] JSON 없음·파싱 실패:', expect.stringContaining('분석 JSON 없음'));
    warn.mockRestore();
  });
  it('문자열 안 날 줄바꿈이 있어도 읽는다', () => {
    const o = '{"results":[{"sourceType":"ISSUE","sourceId":"1","importanceScore":1,"urgencyScore":2,"reason":"가\n나"}]}';
    expect(parsePriorityClassifyJson(o).results[0].reason).toBe('가\n나');
  });
});

describe('reason 길이 (WP-2233)', () => {
  // 모델 출력 한 줄의 reason 만 바꿔 파싱한 결과를 돌려준다.
  const parsedReason = (reason: string) =>
    parsePriorityClassifyJson(
      JSON.stringify({
        results: [{ sourceType: 'ISSUE_DUE', sourceId: '1', importanceScore: 1, urgencyScore: 1, reason }],
      }),
    ).results[0].reason

  it('(a) 파싱 시 긴 reason 은 30자 + 말줄임표로 자른다', () => {
    expect(parsedReason('가'.repeat(200))).toBe('가'.repeat(30) + '…')
  })

  it('(b) 공백을 다듬고 30자 이하·빈 값은 그대로 둔다', () => {
    expect(parsedReason('  ' + 'a'.repeat(30) + '\n')).toBe('a'.repeat(30))
    expect(parsedReason('')).toBe('')
    expect(parsedReason('내일 마감')).toBe('내일 마감')
  })

  it('(c) 서로게이트 쌍(이모지)을 쪼개지 않는다', () => {
    // 이모지 하나가 UTF-16 2칸이라 30칸 상한에서는 15개가 남는다(반쪽 글자 없이).
    expect(parsedReason('😀'.repeat(31))).toBe('😀'.repeat(15) + '…')
  })

  it('(d) 프롬프트가 20자 이내 짧은 구절을 요구하고 예전 「한 줄 근거」 문구는 없다', async () => {
    vi.mocked(messagingAi.runText).mockResolvedValue('{"results":[]}')
    await runHomePriorityClassify(
      { ...baseInput, items: [{ sourceType: 'ISSUE_DUE', sourceId: '1', title: 'A', context: '' }] },
      mockDeps,
    )
    const systemPrompt = vi.mocked(messagingAi.runText).mock.calls.at(-1)![0]
    expect(systemPrompt).toContain('20자 이내')
    expect(systemPrompt).not.toContain('한 줄 근거')
  })
})
