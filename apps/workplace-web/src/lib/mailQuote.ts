// 메일 답장·전달 인용문 조립. 인용문은 Tiptap 에디터를 거치지 않고 raw HTML 로
// 보관·발송되므로(설계 §2), 스키마 정규화 손실 없이 원문 서식이 보존된다.
//
// 단 저장된 body_html 은 <html><head><style> 을 포함한 **완전 문서**다(IMAP·Graph 모두
// 무가공 저장). 그대로 다른 본문에 끼우면 원문 스타일시트가 내가 쓴 문장까지 물들이므로
// 삽입 전에 반드시 언랩한다(설계 §4.1).

import { formatDateMonthDay, formatMailQuoteDate } from '@/lib/formatters';
import { collectQuoteInlineImages, type QuoteInlineImage } from '@/lib/mailInlineImages';
import { decodeAddressHeader, recipientFullLabel } from '@/lib/mailRecipients';
import { escapeHtml } from '@/lib/utils';
import type { EmailMessageDetail } from '@/types/mailMessage';

/**
 * 인용문 조립 결과 — html 은 발송 본문·프리뷰 공용, text 는 plain-text alternative 용.
 * meta 는 작성창 원문 블록(MailQuoteBlock) 요약 줄용 — 발신 표시명·칩용 짧은 날짜(sentAt 없으면 '')·제목.
 */
export interface QuoteParts {
  html: string;
  text: string;
  meta: { from: string; dateShort: string; subject: string };
}

/**
 * ComposeDraft 가 들고 다니는 인용문 — buildQuote 가 mode 를 variant 로 채워 돌려주므로
 * 호출부가 variant 를 따로 적을 일이 없다(mode/variant 불일치 원천 차단).
 */
export type MailQuote = QuoteParts & {
  variant: 'reply' | 'forward';
  /**
   * 인용문이 cid: 로 참조하는 원본 첨부(WP-69). 발송 요청 inlineImages 로 넘겨 서버가 같은 Content-ID 로 재첨부하고,
   * 미리보기(MailQuoteBlock)는 이 첨부로 cid 를 치환해 보여준다. 매칭되지 않은 cid 이미지는 인용문에서 이미 제거됐다.
   */
  inlineImages: QuoteInlineImage[];
};

/**
 * 문서 밖으로 새어 나가는 요소들과 능동 콘텐츠 요소를 함께 제거한다.
 * style/script/link/base/meta/title 은 문서 스코프 이탈, iframe/form/object/embed 는
 * 그대로 두면 발송 본문에 실행형 콘텐츠가 살아남아 수신자에게 재전달되므로(아웃바운드
 * 하드닝) 같은 목록에서 제거한다. table·img·인라인 style·font·bgcolor 는 건드리지 않는다.
 */
const ESCAPING_TAGS = 'style, script, link, base, meta, title, iframe, form, object, embed';

/** 블록 경계로 취급해 텍스트 추출 시 개행을 넣는 태그. */
const BLOCK_TAGS = new Set([
  'P', 'DIV', 'LI', 'TR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE',
]);

/**
 * on* 이벤트 핸들러 속성과 javascript: URL 을 제거한다(아웃바운드 하드닝).
 * data:image/ 는 메일 인라인 이미지에 흔히 쓰이므로 보존하고, 그 외 data: URL 은 제거한다.
 * 이것은 sanitize 가 아니라 "능동 콘텐츠 제거" — style·표·img 등 표현 요소는 그대로 둔다.
 */
function stripActiveContent(root: Element): void {
  root.querySelectorAll('*').forEach((el) => {
    for (const name of el.getAttributeNames()) {
      if (/^on/i.test(name)) {
        el.removeAttribute(name);
        continue;
      }
      if (name === 'href' || name === 'src' || name === 'action') {
        const normalized = (el.getAttribute(name) ?? '').trim().toLowerCase();
        if (normalized.startsWith('javascript:')) {
          el.removeAttribute(name);
        } else if (normalized.startsWith('data:') && !normalized.startsWith('data:image/')) {
          el.removeAttribute(name);
        }
      }
    }
  });
}

/**
 * 메일 원문 HTML 을 파싱해 언랩·하드닝을 마친 document 를 돌려준다.
 * DOMParser 는 live DOM 에 붙지 않으므로 스크립트 실행·이미지 로드가 일어나지 않는다.
 * 연접된 다중 문서(…</html><html>…)도 하나의 body 로 병합되므로 전부 담긴다.
 * buildQuote 가 html·text 를 같은 document 에서 뽑도록(1회 파싱) export 하지 않고 내부에서만 쓴다.
 */
function parseMailHtml(html: string): Document {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  // <head> 안의 것은 body 밖이라 자동 제외되지만, 파서가 잘못된 위치의 style 을
  // body 로 옮기는 경우가 있어 body 기준으로 한 번 더 제거한다.
  doc.body.querySelectorAll(ESCAPING_TAGS).forEach((el) => el.remove());
  stripActiveContent(doc.body);
  return doc;
}

/**
 * 메일 원문 HTML 을 다른 본문에 삽입 가능한 fragment 로 언랩한다.
 * sanitize 가 아니라 언랩 — 표·이미지·인라인 style·서명 색상은 전부 보존하고
 * 범위를 탈출하거나 능동적인 요소만 제거한다.
 */
export function unwrapMailHtml(html: string): string {
  if (!html) return '';
  return parseMailHtml(html).body.innerHTML;
}

/**
 * 블록 요소 경계에 개행을 넣어 평문을 뽑는다. `textContent` 는 블록 사이 구분자가 없어
 * `<p>안녕</p><p>4분기</p>` 가 "안녕4분기" 로 붙어버리므로, p/div/li/tr/h1~6/blockquote/pre
 * 뒤에 개행, td/th 뒤에 탭을 넣는 재귀 워커로 대체한다.
 */
function extractBlockText(root: Element): string {
  const parts: string[] = [];
  function walk(node: Node): void {
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push(node.textContent ?? '');
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    if (el.tagName === 'BR') {
      parts.push('\n');
      return;
    }
    el.childNodes.forEach(walk);
    if (el.tagName === 'TD' || el.tagName === 'TH') {
      parts.push('\t');
    } else if (BLOCK_TAGS.has(el.tagName)) {
      parts.push('\n');
    }
  }
  root.childNodes.forEach(walk);
  // 연속 3개 이상 개행은 2개로 압축.
  return parts.join('').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * AI 가 돌려준 평문 본문(회신 초안·새 메일 초안 WP-576)을 작성 에디터에 넣을 HTML 로 바꾼다.
 * 한 줄 = 한 문단(<p>), 빈 줄 = 빈 문단 — 에디터는 문단 여백이 0 이고 사람이 Enter 로 줄을 나누면 이 모양이 된다
 * (빈 줄을 문단 경계로만 쓰면 문단 사이가 붙어 보인다). 글자는 모두 escape 한다(모델 출력의 HTML 주입 방지).
 */
export function plainTextToMailHtml(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/^\n+|\s+$/g, '')
    .split('\n')
    .map((line) => (line.trim() ? `<p>${escapeHtml(line)}</p>` : '<p></p>'))
    .join('');
}

/** 표시용 발신자 — 이름이 있으면 이름, 없으면 주소(둘 다 nullable). */
function displayFrom(detail: EmailMessageDetail): string {
  return detail.fromName?.trim() || detail.fromAddress || '';
}

/**
 * 머리 값 한 줄로 — 접힌 메일 머리(받는 사람·참조의 CRLF + 탭 들여쓰기)나 이름·제목 안의 줄바꿈·탭을 공백 하나로 모은다.
 * text 머리는 항목 하나가 정확히 한 줄이어야 서버 새 글 추출(HEADER_LOOKAHEAD = 4)이 다섯 줄 머리를 알아보고,
 * html 에서도 값 안 줄바꿈이 머리 모양을 흐트러뜨리지 않는다.
 */
function oneLine(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * 원문 머리 「보낸 사람」 값 — 이름이 있으면 `이름 <주소>`, 없으면 주소, 주소도 없으면 이름만(WP-1746, Outlook 식).
 * 칩·meta 의 짧은 표시명(displayFrom)과 달리 받는 이가 주소까지 알 수 있게 한다.
 */
function headerFrom(detail: EmailMessageDetail): string {
  const name = oneLine(detail.fromName);
  const address = oneLine(detail.fromAddress);
  // 주소가 없는 원문(이름만)은 `이름 <>` 가 되지 않게 이름만 쓴다. 한 사람뿐이라 따옴표 없는 recipientFullLabel 로 쓴다.
  if (!address) return name;
  return recipientFullLabel({ name: name || null, address });
}

/**
 * 원문 머리 줄들 — [항목 이름, 값] 을 순서 고정(보낸 사람 → 보낸 날짜 → 받는 사람 → 참조 → 제목)으로 돌려준다.
 * 이 순서가 서버 새 글 추출(NewContentExtractor, HEADER_LOOKAHEAD = 4)이 머리를 알아보는 규칙과 맞는다.
 * 값이 빈 보낸 날짜·받는 사람·참조 줄은 뺀다 — 「참조: 」처럼 빈 값만 있는 줄을 발송하지 않게.
 * 받는 사람·참조는 몇 명이든 쉼표로 이은 한 줄로 둔다(자르지 않는다 — 서버 추출이 줄 단위로 머리를 본다). 인코딩된 이름은 풀고(WP-3580), 값 안 공백은 oneLine 으로 모은다.
 */
function headerLines(detail: EmailMessageDetail): Array<[string, string]> {
  const lines: Array<[string, string]> = [['보낸 사람', headerFrom(detail)]];
  const sentAt = formatMailQuoteDate(detail.sentAt);
  if (sentAt) lines.push(['보낸 날짜', sentAt]);
  const to = oneLine(decodeAddressHeader(detail.toAddresses ?? ''));
  if (to) lines.push(['받는 사람', to]);
  const cc = oneLine(decodeAddressHeader(detail.ccAddresses ?? ''));
  if (cc) lines.push(['참조', cc]);
  lines.push(['제목', oneLine(detail.subject)]);
  return lines;
}

/**
 * 답장/전달 인용문을 조립한다(WP-1746 — 답장·전달 같은 모양).
 * - html: `<div class="wp_quote gmail_quote"><hr><div>머리 줄들</div><br>원문</div>`. 들여쓰기 blockquote 는 쓰지 않는다.
 *   구분선·머리를 감싸기 **안**에 두어 서버가 `wp_quote`(또는 다른 메일 앱이 보는 `gmail_quote`)에서 자를 때 머리까지 함께 잘리게 한다.
 * - text: 머리 줄들 + 빈 줄 + 원문. 「> 」 접두·구분선 줄은 넣지 않는다(서버 추출에서 새 글 쪽에 남는 잡음이 되므로).
 *   맨 앞 빈 줄은 보낼 때 MailComposeDock 이 붙이므로 넣지 않는다.
 *
 * sentAt 이 null(원문에 발신 시각 정보가 없음)이면 meta.dateShort 는 빈 문자열이고 머리에서 「보낸 날짜」 줄을 뺀다.
 */
export function buildQuote(detail: EmailMessageDetail, mode: 'reply' | 'forward'): MailQuote {
  const subject = detail.subject ?? '';
  const meta = {
    from: displayFrom(detail),
    // 칩용 짧은 날짜 — formatDateMonthDay 는 무효 입력에 '' 를 반환해 가드 불필요(머리용 긴 날짜는 headerLines 가 따로 만든다).
    dateShort: formatDateMonthDay(detail.sentAt),
    subject,
  };

  // bodyHtml 은 한 번만 파싱해 같은 document 에서 html·text 를 모두 뽑는다
  // (이전에는 unwrap ×2 + htmlToText 재파싱으로 같은 문서를 최대 3회 파싱했다).
  let innerHtml = '';
  let innerText = '';
  let inlineImages: QuoteInlineImage[] = [];
  if (detail.bodyHtml) {
    const doc = parseMailHtml(detail.bodyHtml);
    // innerHTML 직렬화 전에 cid 이미지 정리 — 해석 불가 참조는 제거돼 발송·미리보기 모두에서 빠진다
    inlineImages = collectQuoteInlineImages(doc.body, detail.bodyHtml, detail.attachments ?? []);
    innerHtml = doc.body.innerHTML;
    // detail.bodyText 가 비어있지 않으면 그것을 우선(빈 문자열이면 HTML 추출로 폴백).
    innerText = detail.bodyText || extractBlockText(doc.body);
  } else if (detail.bodyText) {
    // 맨 pre 는 긴 문단이 접히지 않고 한 줄로 잘린다. 인용 HTML 은 메일에 실려 나가 앱 CSS 가 없으므로 인라인으로 싣는다 (WP-3519).
    innerHtml = `<pre style="white-space:pre-wrap; word-break:break-word; font-family:inherit">${escapeHtml(detail.bodyText)}</pre>`;
    innerText = detail.bodyText;
  }

  const lines = headerLines(detail);
  // 항목 이름은 굵게, 값은 escape(이름·주소·제목의 < & 가 태그로 읽히지 않게).
  const headerHtml = lines.map(([label, value]) => `<b>${label}:</b> ${escapeHtml(value)}`).join('<br>');
  return {
    html: `<div class="wp_quote gmail_quote"><hr><div>${headerHtml}</div><br>${innerHtml}</div>`,
    text: [...lines.map(([label, value]) => `${label}: ${value}`), '', innerText].join('\n'),
    meta,
    variant: mode,
    inlineImages,
  };
}
