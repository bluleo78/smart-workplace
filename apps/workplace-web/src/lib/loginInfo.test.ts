// 로그인 정보 미리 보기(WP-1296·1297) — 붙여 넣은 auth.json 이 어떤 로그인인지·계정·만료를 읽고, 다른 프로그램의 파일을 알아본다.
// 값은 모두 가짜다(실제 토큰 모양만 흉내 낸다).
import { describe, expect, test } from 'vitest'

import { checkLoginInfo, LOGIN_INFO_MAX } from './loginInfo'

/** 서명 없는 가짜 JWT — 가운데 부분만 의미가 있다. */
function fakeJwt(payload: Record<string, unknown>): string {
  const b64 = btoa(JSON.stringify(payload)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return `h.${b64}.s`
}

const chatgpt = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    auth_mode: 'chatgpt',
    OPENAI_API_KEY: null,
    tokens: {
      id_token: fakeJwt({ email: 'ai-dev@example.com' }),
      access_token: fakeJwt({ exp: 1_800_000_000 }),
      refresh_token: 'rt-fake',
      account_id: 'acc-fake',
    },
    ...over,
  })

/** 키 하나를 뺀 사본 — auth_mode·OPENAI_API_KEY 가 없는 파일을 만든다. */
const without = (v: Record<string, unknown>, key: string) => Object.fromEntries(Object.entries(v).filter(([k]) => k !== key))

const genia = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    genia: { type: 'oauth', access: 'at-fake', refresh: 'rt-fake', expires: 1_800_000_000_000, email: 'ai-dev@example.com', ...over },
  })

/** Gemini(Antigravity) 토큰 파일 — 최상위 token 객체 안에 refresh_token. */
const gemini = (token: Record<string, unknown> = { access_token: 'at-fake', refresh_token: 'rt-fake', expiry: '2026-12-16T05:00:00Z' }) =>
  JSON.stringify({ token, auth_method: 'oauth', unified: { x: 1 } })

describe('checkLoginInfo', () => {
  test('returnsNull_whenEmpty', () => {
    // 아직 넣지 않았으면 아무 안내도 하지 않는다
    expect(checkLoginInfo('  ', 'chatgpt')).toBeNull()
  })

  test('rejects_whenLongerThanServerMax', () => {
    // 형식이 맞아도 서버 상한(16384자)을 넘으면 보내도 400 이라 미리 거절한다 — 상한 딱 그 길이는 받는다
    const padded = (len: number) => {
      const base = chatgpt({ pad: '' })
      return chatgpt({ pad: 'x'.repeat(len - base.length) })
    }
    expect(padded(LOGIN_INFO_MAX + 1).length).toBe(LOGIN_INFO_MAX + 1)
    expect(checkLoginInfo(padded(LOGIN_INFO_MAX + 1), 'chatgpt')).toEqual({
      ok: false,
      reason: '로그인 정보가 너무 깁니다 (최대 16384자) — auth.json 내용만 넣었는지 확인하세요',
    })
    expect(checkLoginInfo(padded(LOGIN_INFO_MAX), 'chatgpt')).toMatchObject({ ok: true })
  })

  test('rejects_whenTooLong_geminiMentionsTokenFileNotAuthJson', () => {
    // Gemini 는 auth.json 이 아니라 토큰 파일 — 문구가 그 파일을 가리킨다. Gen:iA 는 기존 문구 그대로
    const long = JSON.stringify({ token: { refresh_token: 'r' }, pad: 'x'.repeat(LOGIN_INFO_MAX) })
    expect(checkLoginInfo(long, 'gemini')).toEqual({
      ok: false,
      reason: '로그인 정보가 너무 깁니다 (최대 16384자) — 토큰 파일 내용만 넣었는지 확인하세요',
    })
    expect(checkLoginInfo(long, 'genia')).toEqual({
      ok: false,
      reason: '로그인 정보가 너무 깁니다 (최대 16384자) — auth.json 내용만 넣었는지 확인하세요',
    })
  })

  test('readsAccountAndExpiry_whenChatgptLogin', () => {
    // 계정은 id_token 의 email, 만료는 access_token 의 exp(초)
    expect(checkLoginInfo(chatgpt(), 'chatgpt')).toEqual({
      ok: true,
      account: 'ai-dev@example.com',
      expiresAt: new Date(1_800_000_000 * 1000),
    })
  })

  test('rejects_whenChatgptUsesApiKeyMode', () => {
    // API 키로 로그인한 파일은 받지 않는다
    expect(checkLoginInfo(chatgpt({ auth_mode: 'apikey' }), 'chatgpt')).toMatchObject({ ok: false, reason: expect.stringContaining('ChatGPT 로 로그인한 정보가 아니에요') })
  })

  test('accepts_whenChatgptFileHasNoAuthModeAndNoApiKey', () => {
    // 옛 codex 의 auth.json 은 auth_mode 키가 없다 — 갱신 토큰이 있고 API 키가 비었으면 ChatGPT 로그인으로 받는다
    const rest = without(JSON.parse(chatgpt()) as Record<string, unknown>, 'auth_mode')
    expect(checkLoginInfo(JSON.stringify({ ...rest, last_refresh: '2026-11-01T00:00:00Z' }), 'chatgpt')).toMatchObject({ ok: true, account: 'ai-dev@example.com' })
    expect(checkLoginInfo(JSON.stringify(without(rest, 'OPENAI_API_KEY')), 'chatgpt')).toMatchObject({ ok: true })
    expect(checkLoginInfo(JSON.stringify({ ...rest, OPENAI_API_KEY: '' }), 'chatgpt')).toMatchObject({ ok: true })
  })

  test('rejects_whenChatgptFileHasNoAuthModeButHasApiKey', () => {
    // auth_mode 가 없는데 API 키가 들어 있으면 API 키 로그인이다
    const rest = without(JSON.parse(chatgpt({ OPENAI_API_KEY: 'sk-fake' })) as Record<string, unknown>, 'auth_mode')
    expect(checkLoginInfo(JSON.stringify(rest), 'chatgpt')).toMatchObject({ ok: false, reason: expect.stringContaining('ChatGPT 로 로그인한 정보가 아니에요') })
  })

  test('rejects_whenChatgptHasNoRefreshToken', () => {
    // 갱신 토큰이 없으면 AI 가 로그인을 이어 가지 못한다
    const text = chatgpt({ tokens: { id_token: fakeJwt({}), access_token: fakeJwt({}) } })
    expect(checkLoginInfo(text, 'chatgpt')).toMatchObject({ ok: false, reason: expect.stringContaining('갱신 토큰') })
  })

  test('readsAccountAndExpiry_whenGeniaLogin', () => {
    // 만료는 밀리초
    expect(checkLoginInfo(genia(), 'genia')).toEqual({ ok: true, account: 'ai-dev@example.com', expiresAt: new Date(1_800_000_000_000) })
  })

  test('rejects_whenGeniaIsNotOauth', () => {
    expect(checkLoginInfo(genia({ type: 'api' }), 'genia')).toMatchObject({ ok: false, reason: expect.stringContaining('Gen:iA 로그인 정보가 아니에요') })
  })

  test('namesTheOtherProgram_whenWrongKind', () => {
    // 다른 프로그램의 로그인 정보를 넣으면 무엇을 넣었는지 알려 준다
    expect(checkLoginInfo(chatgpt(), 'genia')).toEqual({ ok: false, reason: 'ChatGPT 로그인 정보예요 — Gen:iA 로그인 정보를 넣어 주세요.' })
    expect(checkLoginInfo(genia(), 'chatgpt')).toEqual({ ok: false, reason: 'Gen:iA 로그인 정보예요 — ChatGPT 로그인 정보를 넣어 주세요.' })
  })

  test('rejects_whenNotJsonOrUnknownShape', () => {
    expect(checkLoginInfo('{"auth_mode":', 'chatgpt')).toMatchObject({ ok: false, reason: expect.stringContaining('읽지 못했어요') })
    expect(checkLoginInfo('[1,2]', 'chatgpt')).toMatchObject({ ok: false, reason: expect.stringContaining('읽지 못했어요') })
    expect(checkLoginInfo('{"foo":1}', 'genia')).toMatchObject({ ok: false, reason: expect.stringContaining('다른 프로그램의 파일') })
  })

  test('decodesNonAsciiEmail_asUtf8', () => {
    // JWT 가운데 부분은 UTF-8 — 한글이 섞인 이메일도 깨지지 않는다
    const payload = btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify({ email: '개발@example.com' })))).replace(/=+$/, '')
    const text = chatgpt({ tokens: { id_token: `h.${payload}.s`, access_token: 'x', refresh_token: 'rt-fake' } })
    expect(checkLoginInfo(text, 'chatgpt')).toMatchObject({ ok: true, account: '개발@example.com' })
  })

  test('leavesAccountNull_whenTokensAreNotJwt', () => {
    // 표시용 정보를 못 읽어도 연결은 막지 않는다
    const text = chatgpt({ tokens: { id_token: 'x', access_token: 'y', refresh_token: 'rt-fake' } })
    expect(checkLoginInfo(text, 'chatgpt')).toEqual({ ok: true, account: null, expiresAt: null })
  })
  test('acceptsWithoutAccountOrExpiry_whenGeminiLogin', () => {
    // Gemini 파일에는 알아볼 계정·만료가 없다 — 비워 둔다
    expect(checkLoginInfo(gemini(), 'gemini')).toEqual({ ok: true, account: null, expiresAt: null })
  })

  test('acceptsGeminiFile_withSurroundingWhitespaceAndNewlines', () => {
    // 파일 끝 줄바꿈·앞뒤 공백이 붙어 와도 읽는다
    expect(checkLoginInfo(`\n  ${gemini()}  \n\n`, 'gemini')).toEqual({ ok: true, account: null, expiresAt: null })
  })

  test('rejects_whenGeminiHasNoUsableRefreshToken', () => {
    const reason = '로그인을 이어 갈 정보(갱신 토큰)가 없어요 — agy login 을 다시 해 주세요.'
    expect(checkLoginInfo(gemini({ access_token: 'a' }), 'gemini')).toEqual({ ok: false, reason })
    expect(checkLoginInfo(gemini({ refresh_token: '' }), 'gemini')).toEqual({ ok: false, reason })
    expect(checkLoginInfo(gemini({ refresh_token: '   ' }), 'gemini')).toEqual({ ok: false, reason })
    expect(checkLoginInfo(gemini({ refresh_token: 123 }), 'gemini')).toEqual({ ok: false, reason })
    expect(checkLoginInfo(gemini({ refresh_token: null }), 'gemini')).toEqual({ ok: false, reason })
  })

  test('namesTheOtherProgram_whenGeminiAccountGetsAnotherFile', () => {
    expect(checkLoginInfo(chatgpt(), 'gemini')).toEqual({ ok: false, reason: 'ChatGPT 로그인 정보예요 — Gemini 로그인 정보를 넣어 주세요.' })
    expect(checkLoginInfo(genia(), 'gemini')).toEqual({ ok: false, reason: 'Gen:iA 로그인 정보예요 — Gemini 로그인 정보를 넣어 주세요.' })
  })

  test('rejects_whenGeminiAccountGetsUnknownShapeOrStringToken', () => {
    const reason = 'Gemini 로그인 정보가 아니에요 — agy login 으로 로그인해 주세요.'
    expect(checkLoginInfo('{"a":1}', 'gemini')).toEqual({ ok: false, reason })
    expect(checkLoginInfo('{"token":"abc"}', 'gemini')).toEqual({ ok: false, reason })
  })

  test('rejects_whenGeminiAccountGetsNonObjectJson', () => {
    expect(checkLoginInfo('not json', 'gemini')).toMatchObject({ ok: false, reason: expect.stringContaining('읽지 못했어요') })
    expect(checkLoginInfo('[1]', 'gemini')).toMatchObject({ ok: false, reason: expect.stringContaining('읽지 못했어요') })
  })

  test('namesGemini_whenChatgptOrGeniaAccountGetsGeminiFile', () => {
    expect(checkLoginInfo(gemini(), 'chatgpt')).toEqual({ ok: false, reason: 'Gemini 로그인 정보예요 — ChatGPT 로그인 정보를 넣어 주세요.' })
    expect(checkLoginInfo(gemini(), 'genia')).toEqual({ ok: false, reason: 'Gemini 로그인 정보예요 — Gen:iA 로그인 정보를 넣어 주세요.' })
  })
})

// macOS agy 는 Gemini 로그인을 키체인에 `go-keyring-base64:<base64 JSON>` 으로 둔다(WP-3010) — 서버 LoginInfoNormalizer 와 같이 풀어 읽는다.
describe('checkLoginInfo — macOS 키체인 원문(go-keyring-base64:)', () => {
  const NOT_GEMINI = 'Gemini 로그인 정보가 아니에요 — agy login 으로 로그인해 주세요.'
  const UNREADABLE = '로그인 정보를 읽지 못했어요 — 파일 내용을 빠짐없이 붙여 넣어 주세요.'
  /** 키체인 원문 — 앞붙이 + base64(JSON). ASCII 값만 쓴다. */
  const keyring = (obj: unknown) => 'go-keyring-base64:' + btoa(JSON.stringify(obj))
  const geminiObj = () => JSON.parse(gemini()) as Record<string, unknown>

  test('accepts_whenGeminiKeychainRaw', () => {
    expect(checkLoginInfo(keyring(geminiObj()), 'gemini')).toEqual({ ok: true, account: null, expiresAt: null })
  })

  test('accepts_whenKeychainRawHasSurroundingWhitespaceOrInnerNewlines', () => {
    const raw = keyring(geminiObj())
    const expected = { ok: true, account: null, expiresAt: null }
    expect(checkLoginInfo(`  \n${raw}\n  `, 'gemini')).toEqual(expected)
    const prefix = 'go-keyring-base64:'
    const body = raw.slice(prefix.length)
    // 터미널에서 줄바꿈이 끼어도(base64 가운데 \n) 같은 결과
    expect(checkLoginInfo(`${prefix}${body.slice(0, 10)}\n${body.slice(10, 30)}\r\n${body.slice(30)}`, 'gemini')).toEqual(expected)
  })

  test.each([
    ['앞붙이만', 'go-keyring-base64:'],
    ['base64 아님', 'go-keyring-base64:!!!'],
    ['JSON 배열', keyring(['x'])],
    ['JSON 아님', 'go-keyring-base64:' + btoa('not json')],
    ['UTF-8 아님', 'go-keyring-base64:' + btoa(String.fromCharCode(0xff, 0xfe))],
  ])('rejectsAsNotGemini_whenGeminiKeychainRawIsBroken(%s)', (_name, text) => {
    expect(checkLoginInfo(text, 'gemini')).toEqual({ ok: false, reason: NOT_GEMINI })
  })

  test('agreesWithServer_whenNonAsciiSpaceIsMixedIn', () => {
    // 서버(Java \s·strip)는 ASCII 공백만 지운다 — NBSP 가 base64 에 끼면 서버가 거절하므로 미리 확인도 막는다
    const raw = keyring(geminiObj())
    const prefix = 'go-keyring-base64:'
    const body = raw.slice(prefix.length)
    expect(checkLoginInfo(`${prefix}${body.slice(0, 10)}\u00A0${body.slice(10)}`, 'gemini')).toEqual({ ok: false, reason: NOT_GEMINI })
    // 앞에 붙은 BOM 은 서버가 떼지 않아 키체인 원문으로 보지 않는다 — 읽지 못함
    expect(checkLoginInfo(`\uFEFF${raw}`, 'gemini')).toEqual({ ok: false, reason: UNREADABLE })
  })

  test('saysUnreadable_whenOtherProviderKeychainRawIsBroken', () => {
    expect(checkLoginInfo('go-keyring-base64:!!!', 'chatgpt')).toEqual({ ok: false, reason: UNREADABLE })
    expect(checkLoginInfo('go-keyring-base64:!!!', 'genia')).toEqual({ ok: false, reason: UNREADABLE })
  })

  test('namesGemini_whenChatgptOrGeniaAccountGetsGeminiKeychainRaw', () => {
    expect(checkLoginInfo(keyring(geminiObj()), 'chatgpt')).toEqual({ ok: false, reason: 'Gemini 로그인 정보예요 — ChatGPT 로그인 정보를 넣어 주세요.' })
    expect(checkLoginInfo(keyring(geminiObj()), 'genia')).toEqual({ ok: false, reason: 'Gemini 로그인 정보예요 — Gen:iA 로그인 정보를 넣어 주세요.' })
  })

  test('rejects_whenGeminiKeychainRawHasNoRefreshToken', () => {
    const raw = keyring(JSON.parse(gemini({ access_token: 'at-fake' })))
    expect(checkLoginInfo(raw, 'gemini')).toEqual({ ok: false, reason: '로그인을 이어 갈 정보(갱신 토큰)가 없어요 — agy login 을 다시 해 주세요.' })
  })

  test('doesNotLeakInputInReason_whenKeychainRawIsBroken', () => {
    const r = checkLoginInfo('go-keyring-base64:' + btoa('secret-token-xyz'), 'gemini')
    expect(JSON.stringify(r)).not.toContain('secret-token-xyz')
  })
})
