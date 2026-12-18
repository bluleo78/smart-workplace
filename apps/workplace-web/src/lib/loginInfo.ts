// 로그인 정보 미리 보기(WP-1296·1297·2902) — 관리자가 붙여 넣은 Gen:iA·ChatGPT·Gemini(Antigravity) 로그인 정보(그 프로그램의 로그인 파일 내용)를
// 브라우저에서 먼저 살펴 「어떤 로그인인지 · 어느 계정인지 · 언제까지인지」를 보여 주고, 다른 프로그램의 파일이면 연결 전에 알린다.
// 판정 순서는 서버 LoginInfoNormalizer 와 같다 — 자기 모양이 아니면 Gemini → 나머지 순으로 어느 프로그램의 파일인지 알려 준다.
// macOS 에서는 agy 가 토큰을 키체인에 `go-keyring-base64:<base64 JSON>` 으로 두므로, 그 원문을 붙여 넣어도 서버처럼 풀어 읽는다(WP-3010).
// 최종 확인·다듬기(다른 공급자 자격 증명·API 키 제거)는 서버가 한다 — 여기서는 값을 보내기 전 사람이 알아볼 수 있게만 한다.
import { loginFileRule } from '@/lib/agentAccount';
import { urlBase64ToBytes } from '@/lib/push/keys';
import type { LoginProvider } from '@/types/providerCredential';

/** 살펴본 결과 — ok 면 계정·만료 시각(알 수 있을 때), 아니면 화면에 보일 이유. */
export type LoginInfoCheck =
  | { ok: true; account: string | null; expiresAt: Date | null }
  | { ok: false; reason: string };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** JWT 가운데 부분(payload)을 읽는다 — 서명은 보지 않는다(표시용). UTF-8 로 풀어 한글 이메일도 깨지지 않게. 읽지 못하면 null. */
function jwtPayload(token: unknown): Record<string, unknown> | null {
  if (typeof token !== 'string') return null;
  const part = token.split('.')[1];
  if (!part) return null;
  try {
    const v: unknown = JSON.parse(new TextDecoder().decode(urlBase64ToBytes(part)));
    return isObject(v) ? v : null;
  } catch {
    return null;
  }
}

/** Codex(ChatGPT 로그인) 파일 모양인지 — tokens 가 있다. 옛 codex 는 auth_mode 키 없이 OPENAI_API_KEY·tokens·last_refresh 만 쓴다. */
function looksLikeChatgpt(v: Record<string, unknown>): boolean {
  return isObject(v.tokens);
}

/** OPENAI_API_KEY 가 비었는지(없음·null·빈 문자열) — auth_mode 가 없는 파일은 이것으로 ChatGPT 로그인인지 가린다. */
const apiKeyEmpty = (v: Record<string, unknown>) => v.OPENAI_API_KEY == null || v.OPENAI_API_KEY === '';

/** Gen:iA 파일 모양인지 — 공급자 이름 genia 항목이 있다. */
function looksLikeGenia(v: Record<string, unknown>): boolean {
  return isObject(v.genia);
}

/** Gemini(Antigravity) 파일 모양인지 — 최상위 token 이 객체다. */
function looksLikeGemini(v: Record<string, unknown>): boolean {
  return isObject(v.token);
}

function checkChatgpt(v: Record<string, unknown>): LoginInfoCheck {
  const tokens = v.tokens as Record<string, unknown>;
  // auth_mode 가 있으면 chatgpt 여야 하고(apikey 등은 거절), 없으면 API 키가 비어 있어야 ChatGPT 로그인으로 본다 — 서버 LoginInfoNormalizer 와 같은 규칙.
  const chatgptMode = 'auth_mode' in v ? v.auth_mode === 'chatgpt' : apiKeyEmpty(v);
  if (!chatgptMode) return { ok: false, reason: 'ChatGPT 로 로그인한 정보가 아니에요 — codex login 에서 ChatGPT 로그인을 골라 주세요.' };
  if (typeof tokens.refresh_token !== 'string' || tokens.refresh_token === '') {
    return { ok: false, reason: '로그인을 이어 갈 정보(갱신 토큰)가 없어요 — codex login 을 다시 해 주세요.' };
  }
  const id = jwtPayload(tokens.id_token);
  const access = jwtPayload(tokens.access_token);
  const exp = typeof access?.exp === 'number' ? new Date(access.exp * 1000) : null;
  return { ok: true, account: typeof id?.email === 'string' ? id.email : null, expiresAt: exp };
}

function checkGenia(v: Record<string, unknown>): LoginInfoCheck {
  const g = v.genia as Record<string, unknown>;
  if (g.type !== 'oauth' || typeof g.refresh !== 'string' || g.refresh === '') {
    return { ok: false, reason: 'Gen:iA 로그인 정보가 아니에요 — genia 에서 /login genia 로 로그인해 주세요.' };
  }
  return {
    ok: true,
    account: typeof g.email === 'string' ? g.email : null,
    expiresAt: typeof g.expires === 'number' ? new Date(g.expires) : null,
  };
}

/**
 * Gemini 파일 확인 — token 안 refresh_token 이 비어 있지 않은 문자열이어야 한다. 파일에서 알아볼 계정·만료가 없어 둘 다 비운다
 * (서버는 다른 프로그램의 자격 증명 키만 빼고 나머지 키를 모두 남겨 저장한다).
 */
function checkGemini(v: Record<string, unknown>): LoginInfoCheck {
  const t = v.token as Record<string, unknown>;
  if (typeof t.refresh_token !== 'string' || t.refresh_token.trim() === '') {
    return { ok: false, reason: '로그인을 이어 갈 정보(갱신 토큰)가 없어요 — agy login 을 다시 해 주세요.' };
  }
  return { ok: true, account: null, expiresAt: null };
}

/** macOS 키체인(go-keyring)에 저장된 원문의 앞붙이 — 뒤에 표준 base64 로 감싼 JSON 이 온다(WP-3010). 서버 LoginInfoNormalizer 와 같다. */
const KEYRING_PREFIX = 'go-keyring-base64:';

/** ASCII 공백만 — 서버 Java \s 와 같다. JS \s·trim 은 NBSP·BOM 까지 지워 미리 확인만 통과하고 저장이 400 이 될 수 있다(서버 strip 은 NBSP·BOM 을 남긴다). */
const ASCII_SPACE = /[ \t\n\v\f\r]/g;
const ASCII_EDGE_SPACE = /^[ \t\n\v\f\r]+|[ \t\n\v\f\r]+$/g;

/** Gemini 가 아닌 값을 Gemini 계정에 넣었을 때의 안내 — 서버 LoginInfoNormalizer.NOT_GEMINI 와 같다. */
const NOT_GEMINI = 'Gemini 로그인 정보가 아니에요 — agy login 으로 로그인해 주세요.';

/**
 * 키체인 원문의 앞붙이 뒤 글을 풀어 JSON 글을 꺼낸다 — ASCII 공백(터미널 복사 때 섞인 줄바꿈 등)을 지운 뒤 base64 로 풀고
 * 엄격한 UTF-8 로 읽는다(서버와 같은 규칙). 풀지 못하면 null — 원인·입력은 어디에도 싣지 않는다.
 */
function unwrapKeyring(body: string): string | null {
  try {
    const bin = atob(body.replace(ASCII_SPACE, ''));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    // fatal: 잘못된 UTF-8 이면 대체 문자로 얼버무리지 않고 던진다. ignoreBOM: BOM 도 그대로 남겨 서버처럼 JSON 읽기에서 걸러지게 한다
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    return text;
  } catch {
    return null;
  }
}

/** 로그인 정보를 읽지 못했을 때의 안내 — 서버 LoginInfoNormalizer.UNREADABLE 과 같다. */
const UNREADABLE = '로그인 정보를 읽지 못했어요 — 파일 내용을 빠짐없이 붙여 넣어 주세요.';

/** 로그인 정보(auth.json) 최대 길이 — 서버 @Size(max = 16384) 와 같다. 넘으면 보내도 400 이라 미리 막는다. */
export const LOGIN_INFO_MAX = 16384;

/** 붙여 넣은 로그인 정보를 살펴본다 — 비었으면 null(아직 넣지 않음). 서버 상한보다 길면 읽기 전에 거절한다. */
export function checkLoginInfo(text: string, provider: LoginProvider): LoginInfoCheck | null {
  if (text.trim() === '') return null;
  if (text.length > LOGIN_INFO_MAX) {
    // 파일 이름은 계정 종류 표에서 읽는다(Gemini 는 auth.json 이 아니라 토큰 파일)
    const file = loginFileRule(provider).fileName;
    return { ok: false, reason: `로그인 정보가 너무 깁니다 (최대 ${LOGIN_INFO_MAX}자) — ${file} 내용만 넣었는지 확인하세요` };
  }
  // 앞붙이 확인은 ASCII 공백만 떼고 한다 — 서버 strip 도 BOM·NBSP 를 떼지 않아, 그것이 앞에 붙은 값은 양쪽 모두 키체인 원문으로 보지 않는다(드문 유니코드 공백은 웹이 더 엄격 — 안전한 쪽)
  const trimmed = text.replace(ASCII_EDGE_SPACE, '');
  const keyring = trimmed.startsWith(KEYRING_PREFIX);
  // 키체인 원문은 풀기·JSON 객체 읽기 어느 쪽이 깨져도 gemini 는 「Gemini 아님」, 그 밖은 「읽지 못함」으로 거절한다(서버와 같다)
  const unreadable: LoginInfoCheck = { ok: false, reason: keyring && provider === 'gemini' ? NOT_GEMINI : UNREADABLE };
  const json = keyring ? unwrapKeyring(trimmed.slice(KEYRING_PREFIX.length)) : text;
  if (json === null) return unreadable;
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return unreadable;
  }
  if (!isObject(v)) return unreadable;
  if (provider === 'gemini') {
    if (looksLikeGemini(v)) return checkGemini(v);
    if (looksLikeChatgpt(v)) return { ok: false, reason: 'ChatGPT 로그인 정보예요 — Gemini 로그인 정보를 넣어 주세요.' };
    if (looksLikeGenia(v)) return { ok: false, reason: 'Gen:iA 로그인 정보예요 — Gemini 로그인 정보를 넣어 주세요.' };
    return { ok: false, reason: NOT_GEMINI };
  }
  if (provider === 'chatgpt') {
    if (looksLikeChatgpt(v)) return checkChatgpt(v);
    if (looksLikeGemini(v)) return { ok: false, reason: 'Gemini 로그인 정보예요 — ChatGPT 로그인 정보를 넣어 주세요.' };
    if (looksLikeGenia(v)) return { ok: false, reason: 'Gen:iA 로그인 정보예요 — ChatGPT 로그인 정보를 넣어 주세요.' };
  } else {
    if (looksLikeGenia(v)) return checkGenia(v);
    if (looksLikeGemini(v)) return { ok: false, reason: 'Gemini 로그인 정보예요 — Gen:iA 로그인 정보를 넣어 주세요.' };
    if (looksLikeChatgpt(v)) return { ok: false, reason: 'ChatGPT 로그인 정보예요 — Gen:iA 로그인 정보를 넣어 주세요.' };
  }
  return { ok: false, reason: '다른 프로그램의 파일 같아요 — 안내한 경로의 파일인지 확인해 주세요.' };
}
