// WP-1375: 지시문·user message 에 글을 싣을 때 쓰는 작은 글 다듬기 도우미.
// chat-user-message.ts 가 user-message.ts(→ mcp/tools 를 끌어온다)를 import 하지 않도록 따로 둔다.

// 앞 max 글자(UTF-16 단위)만 남긴다. 자르는 자리가 서로게이트 쌍 가운데면 그 쌍 앞에서 자른다(깨진 글자를 남기지 않게) — API 의 Texts.headUtf16 과 같은 규칙.
export function headUtf16(s: string, max: number): string {
  if (s.length <= max) return s;
  let cut = max;
  if (s.charCodeAt(cut - 1) >= 0xd800 && s.charCodeAt(cut - 1) <= 0xdbff) cut -= 1;
  return s.slice(0, cut);
}

// 글을 max 자로 자르고 넘었으면 「…」를 붙인다(「…」는 max 밖). 서로게이트 쌍은 쪼개지 않는다.
export function clip(s: string, max: number): string {
  return s.length <= max ? s : `${headUtf16(s, max)}…`;
}

// WP-3626: 글을 max 자 안으로(「…」 포함) — 가운데를 줄여 앞(무엇을 했는지)과 끝을 남긴다. 물음과 「정해 주세요」 절은 끝에 있어 끝을 더 길게 남긴다.
// 자른 자리가 이모지 가운데면 남은 반쪽도 버린다.
export function clipMiddle(text: string, max: number): string {
  if (text.length <= max) return text;
  const room = Math.max(0, max - 1); // 「…」 한 글자
  const front = Math.floor(room / 3);
  const tail = text.slice(text.length - (room - front)).replace(/^[\udc00-\udfff]/, '');
  return `${headUtf16(text, front)}…${tail}`;
}

// KST(+9h) 환산 공통 코어 — 절대 시각(UTC Z 든 +09:00 든)을 한국 시각의 날짜·시각·요일 번호(0=일)로 쪼갠다. 읽을 수 없으면 null.
// 서버 시간대와 무관하게 +9시간 산술로만 계산한다.
export function kstParts(iso: string): { date: string; time: string; weekday: number } | null {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const d = new Date(t + 9 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    date: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`,
    time: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`,
    weekday: d.getUTCDay(),
  };
}

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

// 「2026-06-26(금)」 — 지시문의 회차 시각(formatKst)과 확인 카드의 일정 시각이 같은 날짜 표기를 쓴다.
export function dateWithWeekday(d: { date: string; weekday: number }): string {
  return `${d.date}(${WEEKDAYS[d.weekday]})`;
}

// WP-3627: 확인 카드의 일정 시각 문구(KST). 읽을 수 없으면 원문.
// 종일 일정의 날짜는 웹(allDayLocalDate)·API 와 같게 (시각 + 12시간)의 UTC 날짜다 — 한국 자정 저장(앱)과 UTC 자정 저장(M365),
// 자정이 아닌 끝(23:59)까지 같은 날짜가 나온다. 끝 날짜는 배타적이라 그 전날이 마지막 날이고, 시작보다 이르면 시작 날 하루다.
export function formatEventRange(startsAt: string, endsAt: string, allDay: boolean): string {
  const start = kstParts(startsAt);
  const endMs = Date.parse(endsAt);
  if (!start || Number.isNaN(endMs)) return `${startsAt} ~ ${endsAt}`;
  if (allDay) {
    const DAY_MS = 24 * 60 * 60 * 1000;
    // 그 날짜의 UTC 자정.
    const dateMs = (ms: number) => Math.floor((ms + DAY_MS / 2) / DAY_MS) * DAY_MS;
    const first = dateMs(Date.parse(startsAt));
    const last = Math.max(first, dateMs(endMs) - DAY_MS);
    const label = (ms: number) => {
      const d = new Date(ms);
      return dateWithWeekday({ date: d.toISOString().slice(0, 10), weekday: d.getUTCDay() });
    };
    return last > first ? `${label(first)}~${label(last)} 종일` : `${label(first)} 종일`;
  }
  const end = kstParts(endsAt)!;
  return start.date === end.date
    ? `${dateWithWeekday(start)} ${start.time}~${end.time} KST`
    : `${dateWithWeekday(start)} ${start.time} ~ ${dateWithWeekday(end)} ${end.time} KST`;
}

// 이슈챗 글 시각용 "yyyy-MM-dd HH:mm"(KST, 요일 없음). 읽을 수 없으면 원문.
export function formatKstShort(iso: string): string {
  const k = kstParts(iso);
  return k ? `${k.date} ${k.time}` : iso;
}

// 글쓴이 이름 한 줄로 — 이름 속 줄바꿈(\r·\n·U+2028/2029/0085, 둘레 공백 포함)을 공백 하나로 바꾸고, 이름에 넣은
// 「(맡긴 사람)」 글자를 지워 이름으로 가짜 줄·절 제목이나 맡긴 사람 표시를 흉내 내지 못하게 한다.
export function oneLine(s: string): string {
  return s
    .replace(/\s*[\r\n\u2028\u2029\u0085]+\s*/g, ' ')
    .replace(/\(\s*맡긴\s*사람\s*\)/g, '')
    .trim();
}

// 방향 제어·보이지 않는 서식 문자(이모지 사이의 U+200D 는 빼지 않는다)와 공백이 아닌 제어 문자.
const HIDDEN_CHARS = /(?!(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\ufe0f])\u200d\p{Extended_Pictographic})\p{Cf}|(?!\s)\p{Cc}/gu;

// 사람이 보고 판단하는 글에서 보이지 않는 문자를 지운다 — 이름·제목에 U+202E 같은 문자가 있으면 뒤 글자가 뒤집혀 다른 값처럼 보인다.
export function stripHiddenChars(s: string): string {
  return s.replace(HIDDEN_CHARS, '');
}
