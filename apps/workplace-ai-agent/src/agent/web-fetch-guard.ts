// WP-3187 WebFetch 사내 주소 판정 — 홈 AI 비서 라우터의 웹 검색(WebFetch)이 사내망·메타데이터·Works 자신으로 나가지 못하게 막는다.
// 모델이 적는 URL 은 신뢰할 수 없으므로 ① 스킴·포트 ② IP 리터럴(정수·16진·8진·축약 표기는 URL 이 점 표기로 정규화) ③ 사내 이름 ④ DNS 결과를 차례로 본다.
// DNS 는 주입할 수 있게 해 테스트가 네트워크 없이 돈다. 거절 사유(reason)는 로그용 짧은 영어 코드다.
import { promises as dnsPromises } from 'node:dns';
import { isIP } from 'node:net';
import { cutEvidence, cutText, TOOL_RESULT_CUT_SUFFIX, TOOL_RESULT_MAX_CHARS } from './cut-text.js';
import { oneLine } from './memory-block.js';

// WP-3238: 가드가 확인한 주소의 종류 — user(사용자가 쓴 글)·search(검색 결과)·redirect(리다이렉트 목적지)·fetched(실제로 읽은 주소).
// 다음 회차 WebFetch 허용 주소 시드를 AI 답 글이 아니라 이 주소들로만 만들기 위해 서버가 저장한다.
export type WebUrlKind = 'user' | 'search' | 'redirect' | 'fetched';
export type WebUrl = { url: string; kind: WebUrlKind };
// WP-3238: 웹 주소 한 개의 최대 길이. routes/home.ts 의 webFetchSeedUrls 검증 상한과 같은 값을 쓴다 — 이보다 긴 주소를 저장해 두면
// 다음 요청이 400(invalid_payload)으로 거절돼 세션이 계속 실패하므로, 모을 때부터 버린다. API(HomeMessageRepository)도 같은 상한으로 읽기를 막는다.
export const WEB_URL_MAX_LENGTH = 2048;

/** 훅이 모델에 돌려주는 거절 사유 문구. */
export const WEB_FETCH_BLOCKED_REASON = '사내 주소는 읽을 수 없습니다';

/** 스킴·포트로 거절할 때의 사유 문구 — 공개 주소를 「사내 주소」로 잘못 안내하지 않게 따로 둔다(WP-3187). */
export const WEB_FETCH_PORT_REASON = '기본 포트(80·443)의 http·https 주소만 읽을 수 있습니다';

/**
 * 이 실행에서 나오지 않은 주소를 거절할 때 모델에 돌려주는 사유 문구(WP-3187).
 * 프롬프트 주입(검색 결과·페이지 글)이 업무 자료를 공개 URL 쿼리에 실어 내보내는 것을 막으려고, WebFetch 는 사용자가 준 주소나
 * 검색·페이지 결과에 나온 주소만 읽게 한다.
 */
export const WEB_FETCH_UNSEEN_REASON = '이 대화나 검색 결과에 나온 주소만 읽을 수 있습니다';

/**
 * URL 을 비교용으로 정규화한다(new URL().href — 스킴·호스트 소문자, 기본 포트·빈 경로 정리). URL 이 아니면 null.
 * 조각(#)은 서버로 가지 않으므로 떼어, 본 주소와 조각만 다른 주소를 같은 주소로 본다.
 */
export function normalizeUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    url.hash = '';
    return url.href;
  } catch {
    return null;
  }
}

/** 끝에 붙은 문장 부호(, . ; : ! ? ] ' " >)와 짝 없는 ) 를 떼어 낸다(위키 주소 Foo_(bar) 의 괄호는 보존). */
function trimTrailing(raw: string): string {
  let u = raw;
  for (;;) {
    if (/[,.;:!?\]'">]$/.test(u)) u = u.slice(0, -1);
    else if (u.endsWith(')') && (u.match(/\(/g)?.length ?? 0) < (u.match(/\)/g)?.length ?? 0)) u = u.slice(0, -1);
    else return u;
  }
}

/**
 * 자유 글(사용자 메시지, JSON 으로 직렬화한 도구 결과 포함)에서 http(s) URL 을 모두 뽑아 정규화한다.
 * 공백·큰따옴표·꺾쇠·역슬래시(JSON 이스케이프)에서 끊고(작은따옴표는 Ender's_Game 같은 주소에 들어 있어 끊지 않는다) 끝 문장 부호를 뗀다 — 마크다운 링크 "(https://a/x)." 처럼 글에 붙어 나온
 * 주소도 모델이 적을 주소와 같은 꼴이 되게 하려는 것이다. 한글 조사가 바로 붙은 주소("https://a/x를")는 전체와 첫 비 ASCII 글자
 * 앞까지를 함께 모은다(어느 쪽이 진짜 주소인지 글만으로는 모른다). 중복은 한 번만.
 */
export function extractUrls(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/https?:\/\/[^\s"<>\\]+/gi)) {
    const full = trimTrailing(m[0]);
    const cut = full.search(/[\u0080-\uffff]/);
    const ascii = cut < 0 ? full : trimTrailing(full.slice(0, cut));
    for (const u of ascii === full ? [full] : [full, ascii]) {
      const n = normalizeUrl(u);
      if (n) out.add(n);
    }
  }
  return [...out];
}

/** WP-3188 웹 출처 한 건 — 답 아래 「웹 출처」 링크 목록의 항목(ai-agent·API·웹이 같은 이름을 쓴다). */
export interface WebSource {
  title?: string;
  url: string;
}

// 웹 출처 한도 — API 검증(Task 3)과 같은 값이다. 한도를 넘는 것은 조용히 버린다.
const WEB_SOURCE_MAX = 10;
const WEB_SOURCE_URL_MAX = 2000;
const WEB_SOURCE_TITLE_MAX = 300;
// WP-3250: 정리 답 근거에 싣는 검색 스니펫 한 건의 최대 길이.
const WEB_SNIPPET_MAX = 200;
// WP-3250 리뷰 후속: 근거 글 한 건(TOOL_RESULT_MAX_CHARS) 안에서 나누는 몫 — 출처가 길어도 스니펫과 해설이 이만큼은 남는다.
// 덜 쓴 몫은 앞의 것(출처 → 스니펫 → 해설)이 순서대로 가져간다.
const SEARCH_SNIPPETS_SHARE = 900;
const SEARCH_NOTES_SHARE = 1_000;
const SEARCH_QUERY_MAX = 200;
// SDK 는 검색 실패를 results 안의 이 머리로 시작하는 문자열로 준다 — 모델 해설이 아니다.
const WEB_SEARCH_ERROR_HEAD = 'Web search error:';

/** 출처로 받을 수 있으면 정규화한 주소(http(s)·길이 상한 안), 아니면 null — 출처를 넣을 때와 본문 속 새 항목을 판정할 때(WP-3406)가 같은 기준을 쓴다. */
function sourceUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const url = normalizeUrl(raw);
  return url !== null && /^https?:\/\//i.test(url) && url.length <= WEB_SOURCE_URL_MAX ? url : null;
}

/**
 * 출처 목록에 한 건을 더한다(WP-3188) — http/https 만, 길이 한도 안, URL 중복은 첫 것만, 최대 10개. 더한 출처를 돌려준다(버리면 undefined).
 * javascript:·data: 같은 스킴이 링크로 렌더되지 않게 여기서 한 번 더 거른다(API·웹도 다시 검증한다).
 */
function pushSource(out: WebSource[], rawUrl: unknown, rawTitle: unknown): WebSource | undefined {
  if (out.length >= WEB_SOURCE_MAX) return;
  const url = sourceUrl(rawUrl);
  if (url === null || out.some((s) => s.url === url)) return;
  // 한 줄로 줄인다 — 남이 쓴 제목의 줄바꿈이 정리 답 근거에 출처처럼 보이는 가짜 줄을 만들지 못하게(WP-3250).
  const title = typeof rawTitle === 'string' ? cutText(oneLine(rawTitle), WEB_SOURCE_TITLE_MAX, '') : '';
  const source: WebSource = title ? { title, url } : { url };
  out.push(source);
  return source;
}

/** 검색 스니펫을 한 줄로 줄이고 상한에서 자른다(WP-3250). 문자열이 아니면 빈 글. */
function snippetText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return cutEvidence(oneLine(raw), WEB_SNIPPET_MAX, '…');
}

/** 검색 스니펫 한 건 — 출처를 싣지 못하면 조각도 빼려고 짝을 지어 둔다(WP-3250). */
export interface SearchSnippet {
  source: WebSource;
  text: string;
}

/**
 * WebSearch 결과를 한 번만 읽어 검색 결과 주소(urls)와 「웹 출처」 목록(sources)을 함께 만든다 — SDK WebSearchOutput 의
 * results[].content[] 의 url·title(옛 모양 results[].url·title 도 받는다)만 주소로 본다. 스니펫·모델 해설(문자열 항목)처럼 제3자가 쓴 글 속 주소는
 * 모으지 않는다 — 그 주소까지 허용하면 프롬프트 주입이 업무 자료를 쿼리에 실은 주소를 글에 심어 내보낼 수 있다(WP-3187 리뷰 후속).
 * urls 는 WebFetch 허용 주소용(스킴 제한 없음), sources 는 화면 링크용(WP-3188 — http(s)·길이·중복·10개 한도).
 * notes 는 results 의 문자열 항목(모델 해설, 검색 실패 안내는 뺀다)이다 — 한도 정리 답의 근거 글일 뿐이며 그 안의 주소는 urls·sources 에 모으지 않는다(WP-3250).
 * snippets 는 출처로 받은 항목의 snippet 글을 그 출처와 짝지어 sources 순서대로 담는다 — notes 와 같이 근거 글에만 쓴다(WP-3250).
 * 모듈 상태(캐시)를 두지 않는다 — 실행 사이에 한 사용자의 검색 응답이 남지 않게. 훅은 응답마다 이 함수를 한 번만 부른다(sdk-runner).
 */
export function searchResults(response: unknown): { urls: string[]; sources: WebSource[]; snippets: SearchSnippet[]; notes: string[] } {
  const urls = new Set<string>();
  const sources: WebSource[] = [];
  const snippets: SearchSnippet[] = [];
  const notes: string[] = [];
  const results = (parseToolResponse(response) as { results?: unknown } | null)?.results;
  if (!Array.isArray(results)) return { urls: [], sources, snippets, notes };
  for (const r of results) {
    const note = typeof r === 'string' ? r.trim() : '';
    if (note && !note.startsWith(WEB_SEARCH_ERROR_HEAD)) notes.push(note);
    const content = (r as { content?: unknown } | null)?.content;
    for (const item of [r, ...(Array.isArray(content) ? content : [])]) {
      if (!item || typeof item !== 'object') continue; // 문자열 항목은 모델 해설 글이다.
      const { url, title, snippet } = item as { url?: unknown; title?: unknown; snippet?: unknown };
      const n = typeof url === 'string' ? normalizeUrl(url) : null;
      if (n) urls.add(n);
      const source = pushSource(sources, url, title);
      const text = source ? snippetText(snippet) : '';
      if (source && text) snippets.push({ source, text });
    }
  }
  return { urls: [...urls], sources, snippets, notes };
}

/** 근거 글에 적을 제목(없으면 주소) — 제목 속 주소의 스킴을 떼어, 남이 쓴 제목이 진짜 출처 주소처럼 읽히지 않게 한다(WP-3250). */
function evidenceTitle(source: WebSource): string {
  return source.title?.replace(/https?:\/\//gi, '') || source.url;
}

/** 이어 붙인 길이가 max 안인 항목만 순서대로 고른다 — 자리가 없는 항목은 자르지 않고 통째로 빼며, 뒤의 짧은 항목은 계속 본다. */
function fitWhole<T>(items: T[], line: (item: T) => string, separator: string, max: number): { kept: T[]; text: string } {
  const kept: T[] = [];
  let text = '';
  for (const item of items) {
    const next = text ? `${text}${separator}${line(item)}` : line(item);
    if (next.length > max) continue;
    text = next;
    kept.push(item);
  }
  return { kept, text };
}

/** 꼬리까지 max 안에 들게 근거 글을 자른다. */
function fitEvidence(text: string, max: number): string {
  return text.length <= max ? text : cutEvidence(text, max - TOOL_RESULT_CUT_SUFFIX.length, TOOL_RESULT_CUT_SUFFIX);
}

/** 근거 글 첫 줄의 검색어 — 검색을 여러 번 했을 때 어느 결과가 무엇을 찾은 것인지 가려야 한다. 검색어가 없으면 빈 글. */
function queryHead(query: unknown): string {
  const asked = typeof query === 'string' ? cutText(oneLine(query), SEARCH_QUERY_MAX, '…') : '';
  return asked ? `검색어: ${asked}\n` : '';
}

/** 근거 글의 출처 줄. */
function sourceLine(source: WebSource): string {
  return source.title ? `- ${evidenceTitle(source)} — ${source.url}` : `- ${source.url}`;
}

/**
 * 검색 결과를 한도 정리 답의 근거 글로 바꾼다(WP-3250) — 확인할 수 있는 출처(제목 — 주소)를 먼저, 이어 스니펫, 모델 해설 순으로 적는다.
 * 전체가 수집기의 한 건 상한(TOOL_RESULT_MAX_CHARS)을 넘지 않게 여기서 몫을 나눈다 — 수집기가 뒤를 자르면 주소 한가운데가 끊기거나
 * 해설이 통째로 사라진다(리뷰 후속).
 * 첫 줄에 검색어를 적는다 — 검색을 여러 번 했을 때 어느 결과가 무엇을 찾은 것인지 가려야 한다.
 * 실을 것이 없으면 undefined.
 */
export function searchResultText(found: { sources: WebSource[]; snippets: SearchSnippet[]; notes: string[] }, query?: unknown): string | undefined {
  const head = queryHead(query);
  const allNotes = found.notes.join('\n\n');
  // 뒤의 두 칸 몫(다 쓰지 않으면 쓸 만큼만)과 칸 사이 빈 줄을 먼저 떼어 두고, 남은 자리를 출처부터 채운다.
  const gap = '\n\n';
  const notesShare = Math.min(allNotes.length, SEARCH_NOTES_SHARE);
  const snippetLine = (s: SearchSnippet) => `${evidenceTitle(s.source)}\n${s.text}`;
  const snippetsShare = Math.min(found.snippets.map(snippetLine).join(gap).length, SEARCH_SNIPPETS_SHARE);
  const room = TOOL_RESULT_MAX_CHARS - head.length - gap.length * 2;
  const list = fitWhole(found.sources, sourceLine, '\n', room - snippetsShare - notesShare);
  // 출처를 싣지 못한 조각은 뺀다 — 링크로 확인할 수 없는 내용이 답에 들어가거나 다른 출처에 붙지 않게.
  const paired = found.snippets.filter((s) => list.kept.includes(s.source));
  const snippets = fitWhole(paired, snippetLine, gap, room - list.text.length - notesShare).text;
  const notesRoom = room - list.text.length - snippets.length;
  const notes = fitEvidence(allNotes, notesRoom);
  const body = [list.text, snippets, notes].filter(Boolean).join(gap);
  return body ? `${head}${body}` : undefined;
}

/** WebSearch 결과의 검색 결과 주소만 정규화해 준다(WebFetch 허용 목록용). */
export function searchResultUrls(response: unknown): string[] {
  return searchResults(response).urls;
}

/** WebSearch 결과의 「웹 출처」 목록(제목·주소, WP-3188). */
export function searchResultSources(response: unknown): WebSource[] {
  return searchResults(response).sources;
}

/** idx 의 줄 바로 앞 줄이 빈 줄(공백만)인지 — 앞 글을 잘라 복사하지 않고 뒤로 몇 글자만 본다. */
function afterBlankLine(text: string, idx: number): boolean {
  let i = idx - 1;
  if (i < 0 || text[i] !== '\n') return false;
  i -= 1;
  while (i >= 0 && (text[i] === ' ' || text[i] === '\t')) i -= 1;
  return i < 0 || text[i] === '\n';
}

/** 「URL:」 줄의 값이 주소 하나뿐이면 그 주소, 비었거나 공백이 섞였으면 빈 글. */
function loneUrl(value: string): string {
  const url = value.trimEnd();
  return /\s/.test(url) ? '' : url;
}

/** 결과 글의 항목 사이 구분선 — 검색 서버(Exa)가 항목을 이을 때 쓴다. */
const SEARCH_ITEM_SEPARATOR = '\n\n---\n\n';

/**
 * 앞 항목의 주소·본문 뒤에 온 Title 줄(start~end)이 새 항목의 시작인지(WP-3406). 제3자가 쓴 글도 「Title:」 줄을 가질 수 있어 둘 중 하나일 때만 받는다.
 * ① 구분선 바로 뒤이고 다음 구분선 전에 「URL:」 줄이 있다 — 서버가 제목의 줄바꿈을 지우지 않아 URL 줄이 바로 다음 줄이 아닐 수 있다. 그 주소를 출처로
 *    받지 못해도 항목은 나눠, 그 글이 앞 출처의 본문으로 읽히지 않게 한다.
 * ② 구분선은 없지만 빈 줄 바로 뒤이고, 바로 다음 줄이 출처로 받을 수 있는 주소 하나만 적은 「URL:」 줄.
 */
function startsNewItem(text: string, start: number, end: number): boolean {
  if (text.endsWith(SEARCH_ITEM_SEPARATOR, start)) {
    const next = text.indexOf(SEARCH_ITEM_SEPARATOR, end);
    return /^URL:/m.test(text.slice(end, next === -1 ? undefined : next));
  }
  if (!afterBlankLine(text, start)) return false;
  const urlLine = /\nURL:[ \t]*(.*)$/my;
  urlLine.lastIndex = end;
  return sourceUrl(loneUrl(urlLine.exec(text)?.[1] ?? '')) !== null;
}

/**
 * opencode websearch 의 결과 글을 항목(출처 + 본문)으로 읽는다(WP-3188·WP-3349) — 항목마다 「Title: …」「URL: …」 줄 뒤에 「Text:」나 「Highlights:」 본문이 이어지는 형식이다.
 * 항목 단위로 읽는다(리뷰 후속): Title 줄이 새 항목을 열고, 그 항목에서는 본문 표지(Text:·Highlights:)가 나오기 전의 첫 URL 줄만 받는다.
 * 본문은 제3자 글이라 줄머리 「URL:」을 흉내 내도 출처로 받지 않는다 — 같은 항목의 두 번째 URL 줄도 버린다.
 * 주소나 본문이 나온 뒤의 Title 줄은 startsNewItem 이 정한 모양일 때만 새 항목이고, 아니면 앞 항목의 글로 남는다(WP-3406).
 * 남는 위험: 제3자 글이 항목의 모양(빈 줄이나 구분선 뒤의 제목과 주소)을 통째로 흉내 내면 출처가 된다. 글만으로는 진짜 항목과 가를 수 없어 받아들인다 —
 * 더 엄한 규칙도 똑같이 흉내 낼 수 있고, 모양이 조금 다른 정상 출처만 잃는다. 결과의 제목에 줄바꿈과 「URL:」 줄이 들어 있어 그 결과 자신의 주소가 바뀌는 것도 같다.
 * 첫 URL 줄이 빈·공백 섞인 주소면 그 항목은 출처 없이 끝난다(다음 URL 줄에 제목이 붙지 않게). 한도(10개)에 닿으면 더 받지 않는다.
 * 본문(WP-3349)은 받은 URL 줄부터 다음 항목의 Title 줄 앞까지에서 첫 「Text:」·「Highlights:」 표지 뒤의 글이다(한 줄로 줄인다, 없으면 빈 글).
 */
function searchItemsFromText(raw: unknown): SearchSnippet[] {
  const out: WebSource[] = [];
  const items: SearchSnippet[] = [];
  if (typeof raw !== 'string') return items;
  const text = raw.replaceAll('\r\n', '\n'); // 줄 끝이 달라도 빈 줄·구분선을 같게 읽는다.
  // 본문이 아직 끝나지 않은 항목과 그 URL 줄의 끝 위치.
  let open: { item: SearchSnippet; from: number } | undefined;
  const closeItem = (end: number) => {
    if (!open) return;
    const rest = text.slice(open.from, end);
    const marker = /^(?:Text|Highlights):/m.exec(rest);
    // 항목 사이 구분선(---)은 본문이 아니다.
    if (marker) open.item.text = oneLine(rest.slice(marker.index + marker[0].length).trimEnd().replace(/(^|\n)---$/, ''));
    open = undefined;
  };
  // 지금 항목의 상태 — 첫 Title 앞(제목 없는 첫 항목)도 URL 한 줄은 받는다.
  let title: string | undefined;
  let urlTaken = false;
  for (const m of text.matchAll(/^(Title|URL|Text|Highlights):[ \t]*(.*)$/gm)) {
    if (m[1] === 'Title') {
      if (urlTaken && !startsNewItem(text, m.index!, m.index! + m[0].length)) continue;
      closeItem(m.index!);
      if (out.length >= WEB_SOURCE_MAX) break; // 마지막 출처의 본문까지 닫았으면 더 읽을 것이 없다.
      title = m[2];
      urlTaken = false;
      continue;
    }
    if (m[1] === 'Text' || m[1] === 'Highlights') {
      urlTaken = true; // 본문이 시작되면 이 항목은 URL 을 더 받지 않는다.
      continue;
    }
    if (urlTaken) continue; // 본문 속 줄·같은 항목의 두 번째 URL 줄은 출처가 아니다.
    urlTaken = true;
    const source = pushSource(out, loneUrl(m[2]!), title);
    if (!source) continue;
    const item = { source, text: '' };
    items.push(item);
    open = { item, from: m.index! + m[0].length };
  }
  closeItem(text.length);
  return items;
}

/** opencode websearch 결과 글의 「웹 출처」 목록(WP-3188). */
export function webSourcesFromText(text: unknown): WebSource[] {
  return searchItemsFromText(text).map((item) => item.source);
}

/**
 * opencode websearch 의 결과 글을 한도 정리 답의 근거 글로 바꾼다(WP-3349) — 검색어, 출처 줄, 출처별 「제목 + 본문 조각」 순서.
 * 원문을 그대로 실으면 첫 본문이 길 때 수집기의 상한(TOOL_RESULT_MAX_CHARS)에서 뒤 출처가 통째로 잘리므로, 출처 줄을 상한 안에서 먼저 싣고
 * 남은 자리를 남은 출처 수로 나눠 본문을 자른다(덜 쓴 자리는 뒤 출처가 쓴다). searchResultText 처럼 조각을 미리 200자로 자르지 않아 결과가 적으면 더 길게 남는다.
 * 출처를 읽지 못한 글(결과 없음 안내·모르는 형식)은 원문을 검색어와 함께 싣는다. 글이 없으면 undefined.
 */
export function searchTextEvidence(output: unknown, query?: unknown): string | undefined {
  if (typeof output !== 'string' || !output.trim()) return undefined;
  const head = queryHead(query);
  const gap = '\n\n';
  const items = searchItemsFromText(output);
  if (items.length === 0) return `${head}${fitEvidence(output.trim(), TOOL_RESULT_MAX_CHARS - head.length)}`;

  // 출처 줄이 필요한 자리를 먼저 다 쓴다 — 모든 출처가 남는 것이 본문 조각보다 먼저다. 본문은 남은 자리를 나눈다.
  const list = fitWhole(items, (i) => sourceLine(i.source), '\n', TOOL_RESULT_MAX_CHARS - head.length);
  // 출처 줄을 싣지 못한 본문은 뺀다(searchResultText 와 같다).
  const paired = list.kept.filter((i) => i.text);
  let body = list.text;
  paired.forEach(({ source, text }, index) => {
    const title = evidenceTitle(source);
    const left = TOOL_RESULT_MAX_CHARS - head.length - body.length;
    const titleLength = gap.length + title.length + 1;
    // 고르게 나눈 몫이 스니펫 하나보다 작으면 앞 순위부터 그만큼 준다 — 앞을 건너뛰고 맨 뒤 결과만 본문을 얻지 않게.
    const room = Math.min(left, Math.max(Math.floor(left / (paired.length - index)), titleLength + WEB_SNIPPET_MAX)) - titleLength;
    if (room <= TOOL_RESULT_CUT_SUFFIX.length) return; // 제목과 꼬리도 담지 못하는 자리면 본문을 뺀다.
    body += `${gap}${title}\n${fitEvidence(text, room)}`;
  });
  return `${head}${body}`;
}

/**
 * 단계 줄(args)에 실을 WebFetch 주소 — userinfo·쿼리·조각을 떼어 낸다(WP-3188 리뷰 후속).
 * 단계 줄은 home_message.tool_calls 에 저장되고 SSE 로도 나가므로 토큰·자격 증명이 실릴 수 있는 부분을 남기지 않는다. URL 이 아니면 undefined.
 * keepQuery 는 저장·SSE 로 나가지 않는 정리 답 근거 글(fetchResultText)만 쓴다(WP-3250).
 */
export function displayFetchUrl(raw: unknown, opts: { keepQuery?: boolean } = {}): string | undefined {
  if (typeof raw !== 'string') return undefined;
  try {
    const url = new URL(raw);
    url.username = '';
    url.password = '';
    if (!opts.keepQuery) url.search = '';
    url.hash = '';
    return url.href;
  } catch {
    return undefined;
  }
}

// WebFetch 리다이렉트 안내의 줄 — Claude Code 가 다른 호스트로 옮긴 페이지를 따라가지 않고 돌려주는 글이다.
// 목적지 줄은 버전에 따라 「Redirect URL: <주소>」 또는 「Redirect URL (from the server's Location header …): <주소>」다.
const REDIRECT_HEAD = 'REDIRECT DETECTED:';
const REDIRECT_ORIGINAL = /^[ \t]*Original URL: (\S+)[ \t]*$/gm;
const REDIRECT_TARGET = /^[ \t]*Redirect URL(?: \([^)\n]*\))?: (\S+)[ \t]*$/gm;

/**
 * 읽은 페이지 응답을 한도 정리 답의 근거 글로 바꾼다(WP-3250) — 첫 줄에 읽은 주소, 다음에 글.
 * 주소는 userinfo·조각만 떼고 쿼리는 남긴다 — `?id=…` 로 글을 가르는 사이트에서 다른 페이지가 되지 않게(이 글은 저장·SSE 로 나가지 않는다).
 * 성공(2xx)이 아닌 응답과 리다이렉트 안내는 읽은 내용이 아니므로 싣지 않는다(code 가 없으면 글만 보고 판단한다).
 * 실을 글이 없으면 undefined.
 */
export function fetchResultText(response: unknown, requestedUrl: unknown): string | undefined {
  const { code, result } = (parseToolResponse(response) ?? {}) as { code?: unknown; result?: unknown };
  if (typeof code === 'number' && (code < 200 || code > 299)) return undefined;
  if (typeof result !== 'string' || result.startsWith(REDIRECT_HEAD)) return undefined;
  const body = result.trim();
  if (!body) return undefined;
  const url = displayFetchUrl(requestedUrl, { keepQuery: true });
  return url ? `${url}\n${body}` : body;
}

/**
 * WebFetch 결과가 리다이렉트 안내면 그 목적지 주소 하나를, 아니면 null 을 준다(WP-3187 리뷰 후속).
 * 페이지 글이 안내 문구를 흉내 내 주소를 심지 못하게 정확한 모양만 받는다 — 응답 code 가 3xx(정상 페이지는 200 이라 요약 글이
 * 안내를 흉내 내도 걸러진다), result 가 안내 머리로 시작, Original URL·Redirect URL 줄이 하나씩, Original URL 이 이번에 읽으려던 주소와 같은 사이트.
 * 같은 사이트는 호스트가 같거나 www. 만 다른 것이다 — 도구가 http→https 올림·같은 호스트·www 리다이렉트를 먼저 따라간 뒤 그 주소를
 * Original URL 로 적을 수 있어서다(경로·스킴까지 같기를 바라면 정상 리다이렉트를 못 따라간다).
 */
export function redirectTargetUrl(response: unknown, requestedUrl: unknown): string | null {
  const obj = parseToolResponse(response);
  if (!obj || typeof requestedUrl !== 'string') return null;
  const { code, result } = obj as { code?: unknown; result?: unknown };
  if (typeof code !== 'number' || code < 300 || code > 399) return null;
  if (typeof result !== 'string' || !result.startsWith(REDIRECT_HEAD)) return null;
  const originals = [...result.matchAll(REDIRECT_ORIGINAL)];
  const targets = [...result.matchAll(REDIRECT_TARGET)];
  if (originals.length !== 1 || targets.length !== 1) return null;
  if (!sameSite(originals[0]![1]!, requestedUrl)) return null;
  return normalizeUrl(targets[0]![1]!);
}

/** 주소의 사이트 호스트 — 소문자, 앞의 www. 를 뗀다. 파싱하지 못하면 null. */
function siteHost(u: string): string | null {
  try {
    return new URL(u).hostname.replace(/^www\./, ''); // URL 이 호스트를 소문자로 맞춘다.
  } catch {
    return null;
  }
}

/** 두 주소의 호스트가 같거나 앞의 www. 만 다른가. 파싱하지 못하면 거짓. */
function sameSite(a: string, b: string): boolean {
  const h = siteHost(a);
  return h !== null && h === siteHost(b);
}

/** 도구 결과가 JSON 문자열로 올 때도 객체로 읽는다(버전에 따라 직렬화돼 올 수 있다). 객체가 아니면 null. */
function parseToolResponse(response: unknown): object | null {
  if (typeof response === 'string') {
    try {
      const parsed: unknown = JSON.parse(response);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }
  return response && typeof response === 'object' ? response : null;
}

/** 이름 → 주소 목록 조회 함수(기본은 시스템 DNS). */
export type LookupAll = (host: string) => Promise<{ address: string; family: number }[]>;

const defaultLookup: LookupAll = (host) => dnsPromises.lookup(host, { all: true });

/** Works 자신의 호스트(웹·API) — 환경 변수에서 읽어 소문자로 모은다. 없거나 파싱 실패는 건너뛴다. */
export function worksOwnHosts(env: NodeJS.ProcessEnv = process.env): string[] {
  const hosts: string[] = [];
  for (const key of ['WEB_BASE_URL', 'WORKPLACE_API_BASE_URL']) {
    const raw = env[key];
    if (!raw) continue;
    try {
      hosts.push(new URL(raw).hostname.toLowerCase());
    } catch {
      // 깨진 값은 판정에 쓰지 않는다.
    }
  }
  return hosts;
}

/** IPv6 의 16비트 두 묶음(hi·lo)을 점 표기 IPv4 로 바꾼다 — 사상·6to4 주소 안의 IPv4 판정용. */
function v4From(hi: number, lo: number): string {
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}

/**
 * IPv4 점 표기가 막는 대역인가. 기획안 대역에 더해 공인이 아닌 특수 대역(192.0.0/24 IETF·192.0.2/24·198.51.100/24·203.0.113/24 문서용·
 * 198.18/15 벤치마크 — 클라우드 내부에서 쓰이기도 한다)도 막는다(WP-3187 코드 리뷰).
 */
function isBlockedV4(ip: string): boolean {
  const [a, b, c] = ip.split('.').map(Number) as [number, number, number];
  return (
    a === 0 ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

/** IPv6 문자열을 16비트 묶음 8개로 푼다(:: 축약·끝의 점 표기 IPv4 지원). 형식이 틀리면 null. */
function parseV6(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (dotted) {
    const o = dotted[1]!.split('.').map(Number);
    s = s.slice(0, -dotted[1]!.length) + ((o[0]! << 8) | o[1]!).toString(16) + ':' + ((o[2]! << 8) | o[3]!).toString(16);
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 2 ? fill < 1 : fill !== 0) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? fill : 0).fill('0'), ...tail].map((g) => parseInt(g, 16));
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

/**
 * 막는 IP 인가 — IPv4: 0/8·10/8·100.64/10·127/8·169.254/16·172.16/12·192.168/16·224 이상.
 * IPv6: ::/96(::·::1·IPv4 호환 ::a.b.c.d)·::ffff:0:x(SIIT)·64:ff9b::/96(NAT64 — 게이트웨이가 안의 IPv4 로 보내므로 사설 대역을 탈 수 있다)·
 * fc00::/7·fe80::/10·fec0::/10(옛 사이트 로컬)·ff00::/8(멀티캐스트). ::ffff:x 사상은 안의 IPv4 로 판정(점·16진 표기 모두). 그 밖 IPv6 은 공인으로 본다.
 * IP 가 아닌 문자열은 안전하게 막는다.
 */
export function isBlockedIp(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return isBlockedV4(ip);
  if (kind !== 6) return true;
  const g = parseV6(ip);
  if (!g) return true;
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
    return isBlockedV4(v4From(g[6]!, g[7]!));
  }
  // ::/96 — :: 와 ::1, IPv4 호환(::a.b.c.d)까지 통째로 막는다(공인 IPv4 를 이 꼴로 쓸 일은 없다).
  if (g.slice(0, 6).every((x) => x === 0)) return true;
  // ::ffff:0:a.b.c.d(SIIT 변환 주소)도 안의 IPv4 를 가리키므로 막는다.
  if (g.slice(0, 4).every((x) => x === 0) && g[4] === 0xffff && g[5] === 0) return true;
  // 64:ff9b::/96 NAT64 — 안의 IPv4 가 사설이어도 게이트웨이를 거쳐 닿을 수 있어 통째로 막는다.
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return true;
  // 2002::/16 6to4 — 둘째·셋째 묶음이 안의 IPv4 다(2002:c0a8:0101:: = 192.168.1.1). 그 IPv4 로 판정한다.
  if (g[0] === 0x2002) return isBlockedV4(v4From(g[1]!, g[2]!));
  // 2001::/32 Teredo — 터널 뒤 주소를 가늠할 수 없어 통째로 막는다.
  if (g[0] === 0x2001 && g[1] === 0) return true;
  return (
    (g[0]! & 0xfe00) === 0xfc00 || // fc00::/7
    (g[0]! & 0xffc0) === 0xfe80 || // fe80::/10
    (g[0]! & 0xffc0) === 0xfec0 || // fec0::/10
    (g[0]! & 0xff00) === 0xff00 // ff00::/8
  );
}

/** 사내 이름인가 — localhost·사내 접미사·점 없는 단일 이름. host 는 소문자·끝 점 제거 상태. */
function isBlockedName(host: string): boolean {
  return (
    host === 'localhost' ||
    ['.localhost', '.local', '.internal', '.svc', '.cluster.local'].some((suffix) => host.endsWith(suffix)) ||
    !host.includes('.')
  );
}

/**
 * Works 자신의 호스트이거나 그 하위 도메인인가(admin.·mcp.·collab. 같은 형제 서비스가 같은 도메인 아래에 있다 — WP-3187 코드 리뷰).
 * 비교 전에 양쪽 모두 소문자·끝 점 제거로 맞춘다.
 */
function isOwnHost(host: string, ownHosts: readonly string[]): boolean {
  return ownHosts
    .map((o) => o.toLowerCase().replace(/\.$/, ''))
    .some((o) => o !== '' && (host === o || host.endsWith(`.${o}`)));
}

/** WebFetch 가 읽어도 되는 URL 인지 판정한다. 막으면 사유 코드를 돌려준다. */
export async function checkWebFetchUrl(
  raw: string,
  opts: { lookup?: LookupAll; ownHosts?: readonly string[] } = {},
): Promise<{ ok: true } | { ok: false; reason: string }> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'invalid-url' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, reason: 'scheme' };
  // URL 이 기본 포트(80·443)는 비우므로 비어 있지 않으면 다른 포트다.
  if (url.port !== '') return { ok: false, reason: 'port' };
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (isIP(host)) return isBlockedIp(host) ? { ok: false, reason: 'blocked-ip' } : { ok: true };
  const ownHosts = opts.ownHosts ?? worksOwnHosts();
  if (isOwnHost(host, ownHosts)) return { ok: false, reason: 'own-host' };
  if (isBlockedName(host)) return { ok: false, reason: 'blocked-name' };
  let addresses: { address: string }[];
  try {
    addresses = await (opts.lookup ?? defaultLookup)(host);
  } catch {
    return { ok: false, reason: 'dns-fail' };
  }
  if (addresses.length === 0) return { ok: false, reason: 'dns-fail' };
  if (addresses.some((a) => isBlockedIp(a.address))) return { ok: false, reason: 'dns-private' };
  return { ok: true };
}
