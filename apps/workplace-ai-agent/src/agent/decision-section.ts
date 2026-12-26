// WP-1376: 반복 회차 결과 맨 끝 「정해 주세요」 절 판별. run-recurring(회차 결과를 질문으로 보고할지)과 user-message(이어 처리가 받은 질문이
// 「정해 주세요」 질문인지)가 같은 규칙을 쓰도록 한 곳에 둔다 — run-recurring 이 user-message 를 가져다 쓰므로 둘 사이의 순환 가져오기를 피해 따로 뺐다.
import { RECURRING_DECISION_HEADING } from './system-prompt.js';
import { clipMiddle, headOutsideFence, headUtf16, longestFence, openFence, scanLines } from './text-format.js';

// 정규식 특수 문자를 글자 그대로 맞게 감싼다 — 제목 상수를 바꿔도 패턴이 깨지지 않게.
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// 「정해 주세요」 절 제목 줄 패턴 — `#` 1~4개 제목(앞 공백 3칸까지, 굵게·코드 꾸밈, 끝 콜론)이나 굵게만 쓴 줄(`**정해 주세요**`, 콜론은 있어도 된다).
// 모델이 제목 모양을 바꿔 써도 놓치지 않게 관대하게 받는다. 제목 낱말은 띄어쓰기로 나눠 각각 감싸고(특수 문자도 글자 그대로) 사이 공백은 있어도
// 없어도 된다(정해주세요). 테스트가 특수 문자가 든 제목으로도 확인하도록 내보낸다.
export function buildDecisionHeadingRe(heading: string): RegExp {
  const words = heading.trim().split(/\s+/).map(escapeRegExp).join('\\s*');
  return new RegExp(
    `^\\s{0,3}(?:#{1,4}\\s*[*_\`]*\\s*${words}\\s*:?\\s*[*_\`]*\\s*:?|(?:\\*\\*|__)\\s*${words}\\s*:?\\s*(?:\\*\\*|__)\\s*:?)\\s*$`,
  );
}
const DECISION_HEADING_RE = buildDecisionHeadingRe(RECURRING_DECISION_HEADING);
// 절의 경계 — 마크다운 제목 줄(# 1~6개)이나 굵게만 쓴 이름표 줄(`**제안**`, `**제안**:`). 「정해 주세요」 뒤에 이런 줄로 다른 절이 오면 그 절 내용은 항목이 아니다.
const SECTION_BOUNDARY_RE = /^\s{0,3}(?:#{1,6}(?:\s|$)|(?:\*\*|__)[^*_\n]+?(?:\*\*|__)\s*:?\s*$)/;
// 항목 줄 — 번호 목록(1. / 1)) 또는 글머리표(- * +). 프롬프트는 번호 목록을 시키지만 글머리표로 써도 질문으로 본다.
const LIST_ITEM_RE = /^\s*(?:\d+[.)]|[-*+])\s+(.*)$/;
// 항목 내용이 「없음」류면 정할 것이 없다는 뜻이라 항목으로 세지 않는다(프롬프트가 금하지만 모델이 빈 절 대신 쓸 수 있다).
const NONE_ITEM_RE = /^[\s*_`()[\].]*(?:없음|없습니다|해당\s*없음|정할\s*(?:것|항목)(?:이)?\s*없(?:음|습니다))[\s*_`()[\].]*$/;
// 내용으로 치지 않는 줄 — 빈 줄과 가로줄(---, ***, ___).
const BLANK_OR_RULE_RE = /^\s*(?:(?:[-*_]\s*){3,})?$/;

// 정할 것이 있는 항목 줄인지 — 빈 항목과 「없음」류는 아니다.
function isDecisionItem(line: string): boolean {
  const item = LIST_ITEM_RE.exec(line);
  return item != null && item[1].trim() !== '' && !NONE_ITEM_RE.test(item[1]);
}

// 결과를 절로 나눈 한 조각 — 제목이 「정해 주세요」인지, 내용 줄이 있는지, 울타리 밖 항목이 있는지.
interface Section {
  start: number; // 제목 줄이 글에서 시작하는 자리
  decision: boolean;
  hasContent: boolean;
  hasItem: boolean;
}

// 결과가 「정해 주세요」 절로 끝나고 그 절에 항목이 하나라도 있는지 — 있으면 사용자의 답을 기다리는 질문이다.
// - 내용이 있는 마지막 절이 「정해 주세요」여야 한다. 중간의 「정해 주세요」 제목(인용한 메일 글 등) 뒤에 다른 절이 이어지면 질문이 아니다.
// - 절이 비었거나 「없음」뿐이면 질문이 아니다. 코드 울타리 안의 줄은 제목·경계·항목으로 보지 않는다(내용으로는 친다).
// - 참고용 「제안」 절은 제목이 달라 해당하지 않는다.
export function hasDecisionSection(text: string): boolean {
  return decisionSectionStart(text) >= 0;
}

// 위 규칙에 맞는 「정해 주세요」 절의 제목 줄이 시작하는 자리(없으면 -1).
function decisionSectionStart(text: string): number {
  let cur: Section = { start: 0, decision: false, hasContent: false, hasItem: false }; // 지금 읽는 절
  // 내용이 있는 마지막 절 — 「정해 주세요」 절 자신은 제목만 있어도 후보다(비었으면 끝의 hasItem 이 거른다).
  let last: Section | null = null;
  for (const { line, start, fenced } of scanLines(text)) {
    if (fenced) {
      cur.hasContent = true;
      last = cur;
      continue;
    }
    const decision = DECISION_HEADING_RE.test(line);
    if (decision || SECTION_BOUNDARY_RE.test(line)) {
      cur = { start, decision, hasContent: false, hasItem: false };
      if (decision) last = cur;
      continue;
    }
    if (BLANK_OR_RULE_RE.test(line)) continue;
    cur.hasContent = true;
    last = cur;
    if (isDecisionItem(line)) cur.hasItem = true;
  }
  return last != null && last.decision && last.hasItem ? last.start : -1;
}

// 절만으로 한도를 넘어 뒤를 뺐을 때 붙이는 안내 — 보이지 않는 항목을 고르지 않게.
const SECTION_CUT_NOTICE = '\n\n…(글이 길어 뒤 내용은 넣지 못했습니다.)';
// 항목은 모두 남고 그 뒤 글만 뺐을 때 — 표나 「A안: …」 줄로 쓴 선택지가 거기 있었을 수 있다.
const TAIL_CUT_NOTICE = '\n\n…(글이 길어 마지막 항목 뒤의 글은 넣지 못했습니다. 선택지나 조건이 있었을 수 있습니다.)';
// 절 앞에 남는 자리가 이보다 좁으면 앞 글은 빼고 「…」만 둔다.
const MIN_BEFORE_CHARS = 40;

// WP-3626: 질문 글을 max 자 안으로 — 「정해 주세요」 절이 있으면 절을 통째로 남기고 그 앞 글을 줄인다. 제목이나 항목이 빠지면 보이지 않는
// 항목을 고르게 되고, 이어 처리도 「고른 항목만 처리」 규칙을 쓰지 않는다. 절이 없으면 가운데를 줄인다.
export function clipQuestion(text: string, max: number): string {
  if (text.length <= max) return text;
  const start = decisionSectionStart(text);
  if (start < 0) return clipMiddle(text, max);
  const section = text.slice(start);
  const room = max - section.length;
  if (room < 0) return clipSection(section, max);
  if (room < MIN_BEFORE_CHARS) return room >= 2 ? `…\n${section}` : section;
  return endLine(clipMiddle(text.slice(0, start), room - 1)) + section;
}

// 뒤에 절이나 항목이 새 줄에서 시작하게 줄바꿈으로 끝낸다(빈 글은 그대로).
function endLine(s: string): string {
  return s && !s.endsWith('\n') ? `${s}\n` : s;
}

// 절만으로 max 를 넘으면 들어가는 데까지 항목을 통째로 남기고 뺐다고 적는다 — 항목 가운데(하위 줄의 선택지·조건)에서 자르면 온전한 항목으로 보인다.
// 항목 앞 글이 길어 첫 항목도 들어가지 않으면 그 글을 한도의 1/3까지 줄여 항목을 되도록 많이 남기고, 그래도 넘치면 첫 항목을 자르고 「…」로 잘린 것을 보인다.
function clipSection(section: string, max: number): string {
  const limit = max - TAIL_CUT_NOTICE.length;
  const { starts: items, end } = topItems(section);
  const cut = [...items.slice(1), end].filter((s) => s <= limit).at(-1) ?? 0;
  const whole = section.slice(0, cut);
  if (hasDecisionSection(whole)) return whole.trimEnd() + (cut === end ? TAIL_CUT_NOTICE : SECTION_CUT_NOTICE);

  const headingEnd = section.indexOf('\n') + 1;
  // 「없음」 항목은 건너뛴다 — 정할 것이 있는 첫 항목을 남긴다.
  const at = Math.max(0, items.findIndex((s, i) => section.slice(s, items[i + 1]).split('\n').some(isDecisionItem)));
  const lead = section.slice(headingEnd, items[at]);
  const leadMin = Math.min(lead.length, Math.floor(limit / 3));
  const to = [...items.slice(at + 1), end].filter((s) => s - items[at] < limit - headingEnd - leadMin).at(-1);
  const kept = section.slice(items[at], to ?? items[at + 1]).trimEnd();
  const head = section.slice(0, headingEnd) + endLine(clipMiddle(lead, Math.max(leadMin, limit - headingEnd - kept.length - 1)));
  if (to === section.length) return head + kept; // 항목 앞 글만 줄였다
  return head + cutItem(kept, limit - head.length) + (to === end ? TAIL_CUT_NOTICE : SECTION_CUT_NOTICE);
}

// 항목 하나를 max 자 안으로 — 코드 블록 안에서 잘리면 울타리를 닫고 그 뒤에 「…」를 둔다(코드 안의 들여 쓰지 않은 「…」는 목록 항목을 끝낸다).
function cutItem(item: string, max: number): string {
  if (item.length <= max) return item;
  const fenceMax = longestFence(item);
  const room = Math.max(0, max - 1 - (fenceMax ? fenceMax + 2 : 0));
  // 첫 줄의 인라인 코드(```npm i```) 가운데면 줄을 버리는 대신 표지만 뺀다 — 버리면 항목이 통째로 사라져 물음이 없는 글이 된다.
  const cut = headOutsideFence(item, room) || headUtf16(item, room).replace(/[`~]{3,}/g, '');
  const closing = openFence(cut);
  return `${cut}${closing ? `\n${closing}` : ''}${fenceMax ? '\n' : ''}…`;
}

// 절의 맨 위 항목 줄이 시작하는 자리들과, 마지막 항목이 끝나고 다른 글이 시작하는 자리(end — 없으면 절의 끝). 코드 울타리 안의 줄은 세지 않는다.
// 하위 선택지를 맨 위 항목으로 세면 그 사이에서 잘려 선택지가 일부만 보이므로, 확실한 것만 센다.
// - 첫 항목보다 들여 쓴 항목은 세지 않는다. 번호 항목이면 구분 기호가 같고 번호가 이어질 때만 세고, 번호가 다시 시작하면 거기서 그친다.
// - 글머리표 뒤에 빈 줄을 두고 번호 목록이 나오고 그 뒤에 글머리표가 없으면, 앞의 글머리표는 메모이고 번호가 항목이다.
// - 빈 줄 뒤의 들여 쓰지 않은 글은 항목이 끝난 자리다. 그 뒤에 목록이 또 나오면 선택지일 수 있어 끝으로 보지 않는다.
function topItems(section: string): { starts: number[]; end: number } {
  const items: { start: number; no: number; mark: string; afterBlank: boolean }[] = []; // no — 번호(글머리표는 NaN)
  let topIndent = 0;
  let end = section.length;
  let afterBlank = false;
  for (const { line, start, fenced } of scanLines(section)) {
    if (fenced || BLANK_OR_RULE_RE.test(line)) {
      afterBlank = !fenced;
      continue;
    }
    const indent = line.search(/\S/);
    if (LIST_ITEM_RE.test(line)) {
      if (items.length === 0) topIndent = indent;
      if (indent <= topIndent) items.push({ start, no: parseInt(line, 10), mark: /[.)*+-]/.exec(line)![0], afterBlank });
      end = section.length;
    } else if (afterBlank && items.length > 0 && indent <= topIndent) {
      end = Math.min(end, start);
    }
    afterBlank = false;
  }
  const bullets = items.filter((i) => Number.isNaN(i.no));
  const numbers = items.filter((i) => !Number.isNaN(i.no));
  const first = numbers[0];
  const numbered = first && (first === items[0] || (first.afterBlank && bullets.every((b) => b.start < first.start)));
  if (!numbered) return { starts: bullets.map((b) => b.start), end };
  const same = numbers.filter((i) => i.mark === first.mark);
  const restart = same.findIndex((i, n) => i.no !== first.no + n);
  return { starts: same.slice(0, restart < 0 ? undefined : restart).map((i) => i.start), end };
}
