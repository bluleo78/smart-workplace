// src/components/home/homeCopy.test.ts
// 홈 문구 회귀 테스트(WP-3327).
// 왜: 홈 문구는 위젯 본문·휴대폰 요약·위젯 목록에 흩어져 있어, 한 곳만 고치면 옛말이 남거나 다시 들어온다.
// components/home 아래 .ts/.tsx(테스트 제외)에서 주석을 뺀 원문에 옛말이 없는지 본다.
// 홈 밖 화면의 같은 말(메일 앱 「회신필요」, AI 작업 화면 「미시작」 등)은 스캔 대상이 아니다.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const OLD_PHRASES = [
  '빠른 액션',
  '확인하지 않은 필독',
  '지금 신경 쓸 일',
  '다 확인했습니다',
  '다 따라잡았습니다',
  '🎉',
  '여기에 모입니다',
  '알림에서 모두 보기',
  '게시판·필독 전체 보기',
  '여유로운 하루',
  '안읽음',
  '회신필요',
  '회신대기',
  '나를 기다림',
  '손댈 일',
  '모두 위임했거나',
  '미시작',
  'AI 되묻기',
  '최근 변동',
  '건 변동',
  '신경 써야',
]

const homeDir = fileURLToPath(new URL('.', import.meta.url))
const sourceFiles = readdirSync(homeDir, { recursive: true, encoding: 'utf8' }).filter(
  (path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path),
)

// 블록 주석(JSX 주석 포함)과 줄 주석을 지운다. 줄 주석은 줄 머리나 공백 뒤의 // 만 — 문자열 속 주소(https://)는 남긴다.
const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')

describe('홈 문구(WP-3327)', () => {
  it('home 아래 화면 문구에 옛말이 남아 있지 않다', () => {
    // 훑을 파일을 못 찾으면 아래 단언이 거짓으로 통과한다.
    expect(sourceFiles).toContain(join('widgets', 'registry.ts'))
    const offenders = sourceFiles.flatMap((file) => {
      const code = stripComments(readFileSync(join(homeDir, file), 'utf8'))
      return OLD_PHRASES.filter((phrase) => code.includes(phrase)).map((phrase) => `${file}: ${phrase}`)
    })
    expect(offenders).toEqual([])
  })
})
