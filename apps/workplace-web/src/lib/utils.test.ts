import { describe, expect, it } from 'vitest'

import { andParticle, cn, directionParticle, displayNameOf, euroRo, initialOf, objectParticle, subjectParticle, usernameHandle, withEul, withRo } from './utils'

describe('cn — 줄바꿈 클래스 병합 (WP-1073)', () => {
  it('break-words(overflow-wrap)는 break-keep(word-break)과 함께 남는다 — 지워지면 긴 제목이 넘친다', () => {
    expect(cn('break-words break-keep')).toBe('break-words break-keep')
    expect(cn('break-keep', 'break-words')).toBe('break-keep break-words')
  })

  it('같은 묶음끼리는 여전히 뒤의 것이 이긴다', () => {
    expect(cn('break-words wrap-anywhere')).toBe('wrap-anywhere')
    expect(cn('wrap-anywhere', 'break-words')).toBe('break-words')
    expect(cn('break-all break-keep')).toBe('break-keep')
  })
})

// 아바타 이니셜 — 법인 표기·기호로 시작하는 이름이 '(' 같은 기호를 이니셜로 쓰던 문제(WP-198).
describe('initialOf', () => {
  it('일반 이름은 첫 글자', () => {
    expect(initialOf('양동희')).toBe('양')
    expect(initialOf('  Default Workspace')).toBe('D')
  })

  it('앞의 법인 표기((주)·㈜·(유))는 건너뛴다', () => {
    expect(initialOf('(주)아이에이클라우드')).toBe('아')
    expect(initialOf('㈜ 스마트')).toBe('스')
    expect(initialOf('(유) 베타')).toBe('베')
  })

  it('앞의 기호는 건너뛰고 첫 문자·숫자를 쓴다', () => {
    expect(initialOf('[TF] 혁신팀')).toBe('T')
    expect(initialOf('#2 Lab')).toBe('2')
  })

  it('문자·숫자가 없으면 원래 첫 글자, 비었으면 가운뎃점', () => {
    expect(initialOf('***')).toBe('*')
    expect(initialOf('   ')).toBe('·')
    expect(initialOf(null)).toBe('·')
  })
})

describe('subjectParticle', () => {
  it('한글 음절로 끝나면 받침에 따라 이/가, 아니면 「이(가)」 (WP-647)', () => {
    expect(subjectParticle('결제 테스트 프로젝트')).toBe('가')
    expect(subjectParticle('모바일 앱')).toBe('이')
    expect(subjectParticle('Workplace')).toBe('이(가)')
    expect(subjectParticle('v2')).toBe('이(가)')
  })
})

// 이름·검색어 뒤 목적격·접속 조사 — 받침에 맞게, 한글이 아니면 둘 다(WP-679).
describe('objectParticle', () => {
  it('한글 음절로 끝나면 받침에 따라 을/를, 아니면 「을(를)」', () => {
    expect(objectParticle('테스트봇')).toBe('을')
    expect(objectParticle('도우미')).toBe('를')
    expect(objectParticle('Claude')).toBe('을(를)')
  })
})

// 노드 서랍 출력 지우기 알림의 이름 뒤 조사(WP-2179) — 숫자·영문으로 끝나는 이름은 둘 다 적는다
describe('objectParticle 출력 이름(WP-2179)', () => {
  it.each([
    ['승인', '을'], ['날짜', '를'], ['결과 링크', '를'], ['PR', '을(를)'], ['값 1', '을(를)'], ['검토', '를'], ['빌드', '를'], ['완료됨', '을'],
  ])('%s → %s', (name, particle) => {
    expect(objectParticle(name)).toBe(particle)
  })
})

describe('andParticle', () => {
  it('한글 음절로 끝나면 받침에 따라 과/와, 아니면 「와(과)」', () => {
    expect(andParticle('회의실')).toBe('과')
    expect(andParticle('고양이')).toBe('와')
    expect(andParticle('meeting')).toBe('와(과)')
  })
})

describe('euroRo', () => {
  it('받침 있으면 「으로」, 받침 없음·ㄹ받침은 「로」', () => {
    expect(euroRo('목록')).toBe('으로')
    expect(euroRo('체크리스트')).toBe('로')
    expect(euroRo('보드')).toBe('로')
    expect(euroRo('파일')).toBe('로')
  })
})

describe('directionParticle', () => {
  it('받침 있으면 「으로」, 받침 없음·ㄹ받침은 「로」, 한글이 아니면 「(으)로」', () => {
    expect(directionParticle('에픽')).toBe('으로')
    expect(directionParticle('모듈')).toBe('로')
    expect(directionParticle('보드')).toBe('로')
    expect(directionParticle('v2')).toBe('(으)로')
  })
})

// 사용자 아이디 표시 — 이메일형 아이디(admin@host)에 @ 를 또 붙여 「@admin@host」로 보이던 문제(WP-1880).
describe('usernameHandle (WP-1880)', () => {
  it('일반 아이디는 @ 접두를 붙인다', () => {
    expect(usernameHandle('jay')).toBe('@jay')
  })

  it('이메일형 아이디는 이미 @ 가 있으므로 접두를 붙이지 않는다', () => {
    expect(usernameHandle('admin@work-loop.local')).toBe('admin@work-loop.local')
  })

  it('이미 @ 로 시작하면 그대로 둔다 (이중 접두 방지)', () => {
    expect(usernameHandle('@jay')).toBe('@jay')
  })

  it('빈 아이디는 빈 문자열', () => {
    expect(usernameHandle('')).toBe('')
  })
})

describe('displayNameOf (WP-1897)', () => {
  it('이름 → 아이디 → 「사용자」 순으로 대체한다', () => {
    expect(displayNameOf({ name: '김민수', username: 'minsu' })).toBe('김민수')
    expect(displayNameOf({ name: '', username: 'minsu' })).toBe('minsu')
    expect(displayNameOf(null)).toBe('사용자')
  })

  it('공백뿐인 이름은 없는 것으로 보고 아이디를 쓴다(서버 멘션 라벨과 같은 규칙)', () => {
    expect(displayNameOf({ name: '   ', username: 'admin@work-loop.local' })).toBe('admin@work-loop.local')
  })
})

// WP-2491: 버전 번호 뒤 조사 — 끝자리 0·3·6 은 「으로」, 그 밖은 「로」.
describe('withRo', () => {
  it('withRo_byLastDigit', () => {
    expect(withRo(1)).toBe('1로')
    expect(withRo(2)).toBe('2로')
    expect(withRo(3)).toBe('3으로')
    expect(withRo(6)).toBe('6으로')
    expect(withRo(7)).toBe('7로')
    expect(withRo(10)).toBe('10으로')
    expect(withRo(12)).toBe('12로')
    expect(withRo(20)).toBe('20으로')
  })
})

describe('withEul', () => {
  it('withEul_byLastDigit', () => {
    // 받침 있는 끝자리(영·일·삼·육·칠·팔)는 을, 받침 없는 2·4·5·9 는 를
    expect(withEul(2)).toBe('2를')
    expect(withEul(3)).toBe('3을')
    expect(withEul(10)).toBe('10을')
    expect(withEul(1)).toBe('1을')
    expect(withEul(9)).toBe('9를')
  })
})
