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

// 코드 울타리 줄(``` 또는 ~~~, 3개 이상). 목록 표지와 같은 줄에서 여는 것(`1. ``` `, `- ``` `)도 본다. 백틱 뒤 같은 줄에 백틱이 또 있으면(```npm i``` 처럼) 인라인 코드라 울타리가 아니다.
const FENCE_RE = /^(\s{0,3}|\s{0,3}(?:\d{1,9}[.)]|[-*+]) {1,4})(`{3,}(?!.*`)|~{3,})/;

// 열려 있는 울타리. indent 는 닫는 줄에 쓸 들여쓰기다 — 목록 항목 안의 코드 블록을 들여 쓰지 않은 울타리로 닫으면 항목이 끝나고 새 코드 블록이 열린다.
interface Fence {
  indent: number;
  mark: string;
  itemColumn: number; // 목록 표지와 같은 줄에서 열었으면 항목 내용이 시작하는 칸, 아니면 0
}

// 줄 앞 공백의 칸 수(탭은 4칸으로 센다).
function indentOf(line: string): number {
  return /^\s*/.exec(line)![0].replace(/\t/g, '    ').length;
}

// 이 줄에도 울타리가 이어지면 그대로, 아니면 null — 항목 내용보다 덜 들여 쓴 줄이 나오면 목록 항목이 끝나고 그 안의 코드 블록도 끝난다.
function fenceAt(fence: Fence | null, line: string): Fence | null {
  return fence && line.trim() !== '' && indentOf(line) < fence.itemColumn ? null : fence;
}

// 열려 있는 울타리를 닫는 줄인지 — 같은 글자로 같거나 길고, 항목 내용에서(항목 밖이면 줄 처음에서) 3칸 넘게 들여 쓰지 않은 줄.
function closesFence(fence: Fence, line: string): boolean {
  const mark = line.trim();
  return (
    mark.length >= fence.mark.length &&
    mark === fence.mark[0].repeat(mark.length) &&
    indentOf(line) <= fence.itemColumn + 3
  );
}

// 한 줄을 읽은 뒤 열려 있는 울타리(없으면 null).
function nextFence(fence: Fence | null, line: string): Fence | null {
  const open = fenceAt(fence, line);
  if (open) return closesFence(open, line) ? null : open;
  const m = FENCE_RE.exec(line);
  return m && { indent: m[1].length, mark: m[2], itemColumn: m[1].trim() ? m[1].length : 0 };
}

// 글이 끝난 자리에서 열려 있는 울타리(없으면 null).
function fenceAfter(text: string): Fence | null {
  return text.split('\n').reduce(nextFence, null as Fence | null);
}

// 줄마다 글에서 시작하는 자리와 코드 울타리(여닫는 줄 포함) 안인지를 함께 낸다. 목록 표지와 같은 줄에서 연 울타리는 그 줄이 항목이기도 해 안으로 치지 않는다.
export function* scanLines(text: string): Generator<{ line: string; start: number; fenced: boolean }> {
  let fence: Fence | null = null;
  let start = 0;
  for (const line of text.split('\n')) {
    const before = fenceAt(fence, line);
    fence = nextFence(before, line);
    yield { line, start, fenced: before != null || (fence != null && /^\s*[`~]/.test(line)) };
    start += line.length + 1;
  }
}

// 글이 끝난 자리에서 열려 있는 울타리(들여쓰기 + 표지, 없으면 null) — 이 글자를 그대로 한 줄로 넣으면 닫힌다.
export function openFence(text: string): string | null {
  const fence = fenceAfter(text);
  return fence && ' '.repeat(fence.indent) + fence.mark;
}

// 글에서 가장 긴 울타리(들여쓰기 + 표지)의 길이(없으면 0) — 자를 때 닫고 다시 여는 줄의 자리를 남겨 두는 데 쓴다.
export function longestFence(text: string): number {
  return Math.max(0, ...text.split('\n').map((l) => FENCE_RE.exec(l)?.[0].length ?? 0));
}

// headUtf16 과 같되, 자른 끝줄이 울타리로 보이면 그 줄을 버린다 — 줄 처음의 인라인 코드(```npm i```)나 울타리의 반쪽이 없던 코드 블록을 열거나 닫는다.
export function headOutsideFence(s: string, max: number): string {
  const head = headUtf16(s, max);
  const lineStart = head.lastIndexOf('\n') + 1;
  return head.length < s.length && FENCE_RE.test(head.slice(lineStart)) ? head.slice(0, Math.max(0, lineStart - 1)) : head;
}

// 목록 표지와 같은 줄에서 연 코드 블록의 뒤쪽(tail)을 들여 쓰지 않은 울타리로 다시 열 때, 코드 블록이 원래 끝나던 자리에서 끝나게 한다 —
// 4칸 넘게 들여 쓴 닫는 줄은 들여 쓰지 않고, 항목이 끝나 닫는 줄 없이 끝났으면 닫는 줄을 넣는다(뒤에 절이 붙을 수 있어 글 끝에서도 닫는다).
// 자른 자리가 줄 가운데(midLine)면 첫 줄은 들여쓰기가 잘린 코드 줄이라 보지 않는다.
function closeReopened(tail: string, fence: Fence, midLine: boolean): string {
  if (fence.itemColumn === 0) return tail;
  const lines = tail.split('\n');
  const at = lines.findIndex((l, i) => !(midLine && i === 0) && nextFence(fence, l) !== fence);
  if (at < 0) return `${tail}${tail.endsWith('\n') ? '' : '\n'}${fence.mark}`;
  if (fenceAt(fence, lines[at])) lines[at] = lines[at].trim();
  else lines.splice(at, 0, fence.mark);
  return lines.join('\n');
}

// WP-3626: 글을 max 자 안으로(「…」 포함) — 가운데를 줄여 앞(무엇을 했는지)과 끝(물음)을 남긴다. 끝을 더 길게 남긴다.
// 코드 블록 가운데를 자르면 앞쪽 울타리를 닫고 뒤쪽은 다시 연다 — 닫지 않으면 뒤의 물음이 코드로 보이고, 뒤쪽을 열지 않으면 코드 속 제목이 진짜 제목이 된다.
// 끝부분이 줄 처음에서 시작하면 새 줄에 둔다(제목·목록이 「…」 뒤에 붙어 깨지지 않게). 자른 자리가 이모지 가운데면 남은 반쪽도 버린다.
export function clipMiddle(text: string, max: number): string {
  if (text.length <= max) return text;
  const fenceMax = longestFence(text);
  const room = Math.max(0, max - 1 - (fenceMax ? 3 * fenceMax + 5 : 0)); // 「…」 한 글자와 울타리를 닫고, 열고, 다시 닫는 줄
  let front = Math.floor(room / 3);
  let from = text.length - (room - front);
  if (/^[\udc00-\udfff]/.test(text.slice(from, from + 1))) from += 1;
  let lineStart = text.lastIndexOf('\n', from - 1) + 1;
  const nextLine = text.indexOf('\n', from);
  const lineEnd = nextLine < 0 ? text.length : nextLine;
  const line = text.slice(lineStart, lineEnd);
  let reopening = fenceAt(fenceAfter(text.slice(0, lineStart)), line);
  // 울타리 줄 가운데면 반쪽 표지가 남지 않게 그 줄을 버린다.
  if (from > lineStart && (reopening ? closesFence(reopening, line) : FENCE_RE.test(line))) {
    from = Math.min(text.length, lineEnd + 1);
    lineStart = from;
    reopening = nextFence(reopening, line);
  }
  const midLine = from > lineStart;
  // 1이 아닌 번호 항목은 글줄 바로 아래에서 목록이 되지 못한다 — 「…」(또는 잘린 줄)과의 사이에 빈 줄을 둔다.
  const first = midLine ? lineEnd + 1 : from;
  const gap = !reopening && /^\s{0,3}\d{1,9}[.)] /.test(text.slice(first, first + 14)) ? '\n' : '';
  front = Math.max(0, front - (midLine ? 0 : 1) - gap.length); // 「…」 뒤 줄바꿈 자리
  const head = headOutsideFence(text, front);
  const closing = openFence(head);
  const before = closing ? `\n${closing}\n` : fenceMax ? '\n' : '';
  // 다시 여는 울타리는 들여 쓰지 않는다 — 목록 항목 안에서 열리면 들여 쓰지 않은 「…」 줄이 항목과 함께 코드 블록을 끝낸다.
  const reopen = reopening ? `${reopening.mark}\n` : '';
  const tail = reopening ? closeReopened(text.slice(from), reopening, midLine) : text.slice(from, first) + gap + text.slice(first);
  const joined = head + before + (midLine ? `${reopen}…` : `…\n${reopen}`) + tail;
  return headUtf16(joined, max); // 울타리 표지가 max 만큼 긴 글에서만 자른다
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
