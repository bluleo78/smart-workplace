// src/wiki-tools.ts — 노트(위키) 도구. 두 앱 공유(#846, #850, #854).
// 쓰기는 스페이스 멤버십 가드를 서버가 강제하므로 확인 카드 없이 직접 실행한다.
// update_wiki_page 의 409(기준본 없음 — 그 판이 기준본 기록과 판 기록(wiki_revision) 어디에도 없음·HTML 문서 판·현재보다 새 version)는 그대로 throw — 자동 재시도는 하지 않는다. 동시 편집은 서버가 3-way 병합한다(WP-289).
import { LINK_RULE_WIKI } from './link-rule.js';
import type { FileToolOptions } from './file-tools.js';
import { z } from 'zod';
import { nullAsOmitted } from './tool-definitions.js';
import { cursorPageView, dropEmpty, omitKeys, truncatedView } from './compact.js';
import { htmlToText } from './html-text.js';
import { WIKI_EDITS_MAX, wikiEditItem } from './wiki-edit-input.js';
import { applyWikiEdits, applyWikiEditsWithCount, buildMergeDiff, buildOutline, countChangedLines, countEditLines, readLineRange, readSection } from './wiki-edit.js';
import { toSeoulIso } from './issue-view.js';
import type { SharedTool } from './mcp-tool.js';
import type { WikiClaimedAttachment, WikiPageRow, WikiPageRowBase, WikiToolClient } from './tool-client.js';

// WP-357: spaceId 로 한 스페이스 안에서만 찾는다(서버 WikiSearchController 의 spaceId — 멤버가 아니면 서버가 requireRole(VIEWER) 로 404 를 던진다).
export const searchWikiInput = z.object({
  query: z.string().min(1),
  spaceId: z.number().int().positive().optional(),
});
export const getWikiPageInput = z.object({ pageId: z.number().int().positive() });
// WP-357: 요약·판 기록은 별도 도구 없이 상세의 옵션이다 — 꺼져 있으면 추가 요청이 없다.
export const getWikiPageDetailInput = getWikiPageInput.extend({
  includeSummary: z.boolean().optional(),
  includeRevisions: z.boolean().optional(),
  // WP-1307: HTML 문서(kind HTML)의 원본 HTML 도 싣는다 — 기본은 본문 글자(body)만.
  includeSource: z.boolean().optional(),
  // WP-2506: 부분 읽기 — 긴 노트를 통째로 싣지 않고 목차(outline)·섹션·줄 범위만 읽는다. 셋 중 하나만 쓴다.
  // WP-2631: HTML 문서(kind HTML)는 목차·섹션이 없고, includeSource 와 함께 offset/limit 으로 원본 줄 범위를 읽는다.
  outline: z.boolean().optional(),
  section: z.string().min(1).optional(),
  // readLineRange 가 offset<1 을 막지 않으므로 여기서 정수 ≥1 로 막는다.
  offset: z.number().int().min(1).optional(),
  limit: z.number().int().min(1).max(2000).optional(),
  // 이미 가진 판이면 본문 없이 {unchanged:true, version} 만 돌려 토큰을 아낀다.
  ifVersion: z.number().int().min(1).optional(),
}).superRefine((v, ctx) => {
  const modes = [v.outline ? 'outline' : undefined, v.section !== undefined ? 'section' : undefined, v.offset !== undefined || v.limit !== undefined ? 'offset/limit' : undefined].filter(Boolean);
  if (modes.length > 1) ctx.addIssue({ code: 'custom', message: `outline·section·offset/limit 은 하나만 줍니다(받은 것: ${modes.join(', ')}).` });
});
// 판 번호는 get_wiki_page 의 revisions[].version 이다(update_wiki_page 의 version 은 저장 기준 판이라 다른 값).
export const restoreWikiRevisionInput = z.object({
  pageId: z.number().int().positive(),
  version: z.number().int().min(1),
  // WP-2628: 응답은 {pageId, version, 본문 요약} 만 — 복원된 본문까지 돌려받으려면 true(토큰 절감).
  returnBody: z.boolean().optional(),
});
export const listWikiPagesInput = z.object({
  spaceId: z.number().int().positive(),
  // WP-352: 큰 스페이스의 트리가 잘렸을 때 그 페이지의 하위만 따로 펼쳐 보는 용도.
  parentId: z.number().int().positive().optional(),
});
// WP-1766: 내 최근·즐겨찾기 노트 — 드라이브 list_my_drive_files 와 같은 모양. null = 생략. limit 은 받지 않는다 — 서버 기본 50(서버는 limit 1~50 을 받지만 화면처럼 보내지 않는다).
export const listMyWikiPagesInput = z.object({
  view: z.enum(['recent', 'starred']),
  cursor: nullAsOmitted(z.string()),
});

/**
 * 최근·즐겨찾기 행 → LLM 뷰(WP-1766). 공통 필드를 한곳에서 만든다: spaceName → space, 조상 제목은 ` › ` 로 이어 path(조상이 없으면 키 생략),
 * url 은 서버 값 그대로(MCP 는 주소를 만들지 않는다). spaceId 는 내보내지 않는다.
 */
function wikiPageRowView(r: WikiPageRowBase) {
  return {
    pageId: r.pageId,
    title: r.title,
    space: r.spaceName,
    ...(r.ancestorTitles.length > 0 && { path: r.ancestorTitles.join(' › ') }),
    url: r.url,
  };
}

/** 한 번에 돌려줄 트리 노드 수 상한 — 넘으면 위쪽 계층부터 이 수만큼만 담고 truncated 로 알린다(수천 페이지 스페이스의 토큰 폭주 방지). */
const MAX_WIKI_TREE_NODES = 500;
/**
 * 서버 노트 검색이 거는 상한(WikiPageService.search 의 pages.search(..., 50), 최근 수정순). 서버가 잘렸는지 알리지 않아
 * 이 수에 닿으면 더 있을 수 있다고 본다. 서버 상한을 바꾸면 이 값도 맞춘다.
 */
const SEARCH_SERVER_CAP = 50;
/** get_wiki_page 의 includeRevisions 가 싣는 판 수(최신순). 서버는 최대 200건을 주는데 판마다 편집자·사유가 있어 넘기면 잘라 revisionsOmitted 로 알린다. */
const MAX_REVISIONS = 30;
/**
 * get_wiki_page includeSource 가 싣는 HTML 문서 원본 글자 수 상한(WP-1307) — 원본은 최대 5MB 라 그대로 실으면 대화 토큰을 다 쓴다. 넘으면
 * 앞부분만 싣고 htmlTruncated 로 알린다(잘린 원본으로 통째 바꾸면 뒷부분이 지워지므로 그때는 바꾸지 않게 안내한다).
 */
const MAX_HTML_SOURCE_CHARS = 200_000;
// WP-1243: 만들면서 본문도 쓸 수 있다 — body(마크다운) 또는 html(HTML 산출물을 HTML 블록 하나로). 둘 다 주면 거부한다.
// title 은 html 의 <title> 로 대신할 수 있어 스키마에서는 선택이고, 둘 다 없으면 핸들러가 거부한다.
export const createWikiPageInput = z.object({
  spaceId: z.number().int().positive(),
  title: z.string().min(1).max(255).optional(),
  parentId: z.number().int().positive().optional(),
  body: z.string().optional(),
  html: z.string().min(1).optional(),
  // WP-2629: upload_file 로 스테이징한 텍스트 파일을 body·html 대신 본문 출처로 쓴다 — 모델이 문서를 다시 쓰지 않게. 출처는 넷 중 하나만.
  bodyFileId: z.number().int().positive().optional(),
  htmlFileId: z.number().int().positive().optional(),
  // WP-1307: html 을 HTML 블록으로 바꾸지 않고 원본 그대로 「HTML 문서」 페이지로 만든다.
  asDocument: z.boolean().optional(),
  // WP-2628: 응답은 {pageId, version, 본문 요약} 만 — 저장된 본문까지 돌려받으려면 true(토큰 절감).
  returnBody: z.boolean().optional(),
});
/**
 * 노트 첨부 클레임 응답 → LLM 뷰(WP-1545). images 는 예전 호출자 호환으로 이미지만 남기고(파일까지 넣으면 옛 프롬프트가 PDF 를
 * ![](url) 로 쓴다), files 는 모든 첨부를 이름·MIME·이미지 여부와 함께 싣는다. image 가 없는 응답(옛 서버)은 이미지만 받던 때라 이미지로 본다.
 */
export function toClaimedAttachmentsView(claimed: WikiClaimedAttachment[]) {
  const isImage = (a: WikiClaimedAttachment) => a.image !== false;
  return {
    images: claimed.filter(isImage).map(({ fileId, url }) => ({ fileId, url })),
    files: claimed.map((a) => ({ fileId: a.fileId, url: a.url, name: a.originalName, mimeType: a.mimeType, isImage: isImage(a) })),
  };
}

// update_wiki_page 의 edits 상한·항목 스키마는 wiki-edit-input.ts 에 둔다(update_issue bodyEdits 와 공용).
// 서버는 부분 수정을 지원한다(title/body 생략 = 현재 값 유지) — 기준 판(version) 규칙은 아래 updateWikiPageInput 주석.
// WP-2630: 노트 수정은 이 도구 하나다 — 본문을 바꾸는 방법은 body(전체)·html(HTML 문서 전체)·edits(부분) 중 하나만, 셋 다 없으면 제목만 바꾼다.
// WP-2629: bodyFileId·htmlFileId(스테이징 파일 = body·html 전체 교체)도 같은 출처라 다섯 중 하나만 받는다.
// version: body/html(및 그 파일 출처) 전체 교체에는 기준 판(필수). edits 에는 선택(다르면 baseChanged — 적용은 늘 현재 본문 기준). 제목만 바꿀 때는 선택(없으면 현재 판을 읽어 쓴다).
export const updateWikiPageInput = z
  .object({
    pageId: z.number().int().positive(),
    version: z.number().int().min(1).optional(),
    title: z.string().max(255).optional(),
    body: z.string().optional(),
    // WP-1307: HTML 문서(kind HTML) 페이지의 원본 HTML 을 통째로 바꾼다. 빈 원본(빈 문서)도 받는다.
    html: z.string().optional(),
    // WP-2629: 스테이징 파일을 body·html 대신 출처로 쓴다(bodyFileId = body, htmlFileId = html) — 모델이 문서를 다시 쓰지 않게.
    bodyFileId: z.number().int().positive().optional(),
    htmlFileId: z.number().int().positive().optional(),
    edits: z.array(wikiEditItem).min(1).max(WIKI_EDITS_MAX).optional(),
    // WP-424: upload_file 로 스테이징한 파일 — 저장 전에 이 페이지 첨부로 묶고, 응답 files(이미지는 images 에도)의 url 을 본문에 쓴다(WP-1545).
    fileIds: z.array(z.number().int().positive()).max(10).optional(),
    // WP-2505: 저장 응답은 {pageId, version, changedLines…} 만 준다 — 본문까지 돌려받으려면 true(토큰 절감).
    returnBody: z.boolean().optional(),
  })
  .superRefine((v, ctx) => {
    const modes = (['body', 'html', 'bodyFileId', 'htmlFileId', 'edits'] as const).filter((k) => v[k] !== undefined);
    const whole = v.body !== undefined || v.html !== undefined || v.bodyFileId !== undefined || v.htmlFileId !== undefined;
    if (modes.length > 1) {
      ctx.addIssue({ code: 'custom', message: `body·html·bodyFileId·htmlFileId·edits 는 하나만 줍니다(받은 것: ${modes.join(', ')}). 한 곳만 고칠 때는 edits, 전체를 새로 쓸 때만 body/html(파일이면 bodyFileId/htmlFileId).` });
    } else if (modes.length === 0 && v.title === undefined) {
      ctx.addIssue({ code: 'custom', message: '바꿀 것이 없습니다 — title, body, html, bodyFileId, htmlFileId, edits 중 하나는 줍니다.' });
    } else if (whole && v.version === undefined) {
      ctx.addIssue({ code: 'custom', message: 'body·html·bodyFileId·htmlFileId 로 전체를 바꿀 때는 기준 판 version 이 필요합니다(get_wiki_page 의 version 또는 직전 저장의 version).' });
    }
  });

// parentId 는 생략이 아닌 명시(null=최상위)로 받는다 — 생략을 루트로 해석하면 위치만 바꾸려던 호출이 페이지를 루트로 끌어올린다.
export const moveWikiPageInput = z.object({
  pageId: z.number().int().positive(),
  parentId: z.number().int().positive().nullable(),
  position: z.number().int().min(0).optional(),
});

/**
 * HTML 블록 펜스(WP-1243) — 소스 안 가장 긴 백틱 줄보다 한 개 더(최소 3개). 소스의 어떤 줄도 펜스를 닫지 못하게 한다.
 * 웹 노트 편집기 직렬화(packages/wiki-editor-schema 의 htmlEmbedFence)와 같은 규칙을 옮겨 둔다 — 그 패키지는 tiptap 을 peer 로 두는
 * 소스 전용 패키지라 tsc 로 dist 를 내는 이 패키지가 의존할 수 없다. 규칙을 바꾸면 두 곳을 함께 바꾼다.
 */
export function htmlEmbedFence(source: string): string {
  let longest = 0;
  for (const run of source.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  return '`'.repeat(Math.max(3, longest + 1));
}

/**
 * HTML 문서 → 노트 본문(WP-1243): HTML 블록 하나(```html-embed). 편집기 직렬화와 같은 모양(펜스 + 정보 문자열 + 소스 + 줄바꿈 + 펜스)이라 웹에서
 * 열고 저장해도 그대로다. 줄바꿈은 \n 으로 맞추고 끝 공백 줄은 뗀다(문서 끝 공백은 그려지는 모양과 무관).
 */
export function htmlToWikiBody(html: string): string {
  const source = html.replace(/\r\n?/g, '\n').replace(/\s+$/, '');
  const fence = htmlEmbedFence(source);
  return `${fence}html-embed\n${source}\n${fence}`;
}

/** HTML 문서의 <title> 글자(태그·엔티티를 풀고 공백을 접어 255자까지). 없거나 비면 undefined — create_wiki_page 의 title 대신 쓴다. */
export function htmlDocumentTitle(html: string): string | undefined {
  const m = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html);
  let title = m ? htmlToText(m[1]).replace(/\s+/g, ' ').trim().slice(0, 255) : '';
  // 255 에서 잘린 자리가 서로게이트 쌍(이모지 등) 한가운데면 홀로 남은 high surrogate 를 뗀다(서버 상한은 UTF-16 255자).
  if (/[\uD800-\uDBFF]$/.test(title)) title = title.slice(0, -1);
  title = title.trim();
  return title || undefined;
}

/** body·html 중 하나를 본문으로 — 둘 다 없으면 undefined(빈 페이지). 출처가 둘 이상인지는 assertSingleSource 가 먼저 막는다. */
function resolveBody(body: string | undefined, html: string | undefined): string | undefined {
  return html !== undefined ? htmlToWikiBody(html) : body;
}

type SourceArgs = { body?: string; html?: string; bodyFileId?: number; htmlFileId?: number };

/** 본문 출처(body·html·bodyFileId·htmlFileId)가 둘 이상이면 어느 쪽을 뜻했는지 알 수 없어 서버·파일을 부르기 전에 거부한다(WP-2629). */
function assertSingleSource(v: SourceArgs): void {
  const given = (['body', 'html', 'bodyFileId', 'htmlFileId'] as const).filter((k) => v[k] !== undefined);
  if (given.length > 1) {
    throw new Error('본문 출처는 하나만 줍니다 — body·html·bodyFileId·htmlFileId 중 하나만 주세요.');
  }
}

/**
 * 본문 출처를 문자열로 푼다(WP-2629) — 호출자가 assertSingleSource 로 배타를 먼저 확인한 뒤, bodyFileId·htmlFileId 면 스테이징 파일을 읽어 body·html 로 바꿔 돌려준다.
 * 이후 기존 html/body 경로가 그대로 처리한다. 파일 읽기 실패는 그대로 던진다(호출자는 페이지를 만들거나 저장하기 전에 부른다).
 * bodyFileId 만 줄바꿈을 \n 으로 맞춘다(리뷰 후속) — Windows .md 의 \r 이 남으면 changedLines·여러 줄 edits 가 어긋난다(html 은 htmlToWikiBody 가 맞추고 asDocument 원본은 그대로).
 */
async function resolveSource(client: Pick<WikiToolClient, 'readStagedTextFile'>, v: SourceArgs): Promise<{ body?: string; html?: string }> {
  if (v.bodyFileId !== undefined) {
    const text = await readNonEmptyStagedFile(client, v.bodyFileId);
    return { body: text.replace(/\r\n?/g, '\n') };
  }
  if (v.htmlFileId !== undefined) return { html: await readNonEmptyStagedFile(client, v.htmlFileId) };
  return { body: v.body, html: v.html };
}

/**
 * 스테이징 파일 내용을 읽되 빈 파일은 거절한다(WP-2629 리뷰) — 빈 파일로 노트·HTML 문서를 통째로 비우는 것은 잘못 올린 파일일 가능성이 커
 * 저장하지 않는다. 비우려는 뜻이면 body:""·html:"" 로 직접 준다. 공백·줄바꿈만 있는 파일도 같은 결과(빈 노트)라 비어 있는 것으로 본다(리뷰 후속).
 */
async function readNonEmptyStagedFile(client: Pick<WikiToolClient, 'readStagedTextFile'>, fileId: number): Promise<string> {
  const { content } = await client.readStagedTextFile(fileId);
  if (content.trim() === '') {
    throw new Error(`파일(fileId ${fileId})이 비어 있거나 공백뿐입니다 — 본문으로 쓸 파일을 다시 올려 주세요. 저장하지 않았습니다.`);
  }
  return content;
}

/**
 * 노트 본문 형식·편집 규칙(WP-1243) — 본문은 마크다운에 HTML 이 섞일 수 있고(WP-1240 페이지 스타일·스타일 컨테이너, WP-1242 HTML 블록), AI 가
 * 이 HTML 을 고쳐 쓰거나 지우면 노트 모양이 깨진다.
 *
 * 도구 설명에는 짧은 요약만 싣고 전문은 get_wiki_page 응답의 bodyFormat 으로 준다 — 외부 MCP 는 도구 정의를 매 대화에 전부 싣고 그 크기에 상한이
 * 있다(tool-naming.test.ts 의 DEFINITION_TOKEN_CAP). 전문은 HTML 이 든 본문을 읽었을 때만, 곧 고치기 직전에 실려 비용이 그때만 든다.
 */
export const WIKI_BODY_FORMAT_GUIDE =
  'The body is Markdown that also holds HTML: one page stylesheet <style data-wp-style>...</style>; styled containers written as an ' +
  'opening tag line (e.g. <div class="card" style="...">, also section, article, ...), a blank line, Markdown content, a blank line, ' +
  'then the closing tag line; inline <span class/style>; and ```html-embed fenced blocks holding a full HTML document (scripts, canvas) ' +
  'shown in an isolated frame. When editing: keep the <style data-wp-style> block and container tag lines, with their blank lines, ' +
  'unchanged when changing text inside them; never edit inside an html-embed block unless asked, and keep its fence (backtick count) ' +
  'as is; write ordinary text as plain Markdown, never wrap it in HTML. To turn an HTML artifact into a note, either convert it ' +
  '(static content to Markdown, page CSS into one <style data-wp-style>, styled containers kept with their blank lines, each ' +
  'script/canvas part as an html-embed block holding a full HTML document with its own styles and scripts), or pass the raw HTML as ' +
  'create_wiki_page html to keep it whole as one html-embed block.';

/**
 * 「HTML 문서」 페이지(kind HTML, WP-1307) 읽기·고치기 안내 — get_wiki_page 가 HTML 문서를 돌려줄 때만 bodyFormat 으로 싣는다(정의에는 싣지 않는다).
 */
export const WIKI_HTML_DOCUMENT_GUIDE =
  'kind HTML = an HTML document page shown as is in an isolated frame. body is text extracted from it (read-only view). ' +
  'get_wiki_page includeSource adds the raw html (htmlTruncated: cut at 200000 chars, do not replace the whole source then; read further with includeSource + offset/limit line ranges — a single line longer than 200000 chars stays cut, so change it only with edits taken from the part you saw). ' +
  'To change one spot call update_wiki_page edits ({oldText,newText} only, no section; matched against the full source); to rewrite it all use html = the whole new source and version (not body); 409 = changed since, re-read. ' +
  // WP-1308: 사람이 「편집」으로 잠근 동안은 원본을 바꿀 수 없다 — 다시 시도하지 말고 사용자에게 알리게 한다.
  "409 saying someone is editing (편집 중) = a person holds the edit lock: don't retry, tell the user to try after they save.";

/** 줄 맨 앞 HTML 블록 여는 펜스(접두: 공백·인용 >·목록 기호·번호) — bodyHasHtml 과 countHtmlEmbedBlocks 가 같은 규칙을 쓰게 한 곳에 둔다(WP-2628). */
const HTML_EMBED_FENCE = '^[ \\t>*+\\-\\d.)]*`{3,}html-embed';

/**
 * 본문에 HTML(한 줄 안에서 닫힌 태그·HTML 블록 펜스)이 있는지 — 있을 때만 get_wiki_page 가 bodyFormat 을 싣는다. 태그 모양은 API 평문 추출
 * (WikiPlainText.HTML_TAG)과 같다. 비교식이 태그로 잘못 보여도 안내가 더 실릴 뿐이라 해가 없다.
 */
export function bodyHasHtml(body: unknown): boolean {
  return typeof body === 'string' && (/<\/?[A-Za-z][\w-]*(?:\s[^<>\n]*)?\/?>/.test(body) || new RegExp(HTML_EMBED_FENCE, 'm').test(body));
}

/** position 생략 시 보낼 값 — 서버가 0..형제수로 잘라 맨 끝에 놓는다(서버 필드가 Integer). */
const APPEND_POSITION = 2_147_483_647;

/**
 * 페이지 트리 노드 — 자식이 없으면 children 을 생략해 응답을 줄인다. hiddenChildren 은 상한 때문에 children 에 못 담은 직계 자식 수
 * (잘린 노드에만 있다 — list_wiki_pages 의 parentId 로 펼친다).
 */
export interface WikiPageNode {
  id: number;
  title: string;
  children?: WikiPageNode[];
  hiddenChildren?: number;
}

/**
 * 평면 페이지 목록(parentId·position) → 중첩 트리. 서버는 평면 목록만 주고, LLM 이 parentId 를 따라가며 계층을
 * 재구성하면 자주 틀리므로 핸들러가 조립한다. 부모가 목록에 없는 페이지(권한·정합성 문제)는 잃지 않게 최상위로 올린다.
 * rootId 를 주면 그 페이지의 하위 트리만 만든다(없는 페이지면 빈 트리).
 * maxNodes 를 주면 위쪽 계층부터 너비 우선으로 그 수만큼만 담는다 — 담긴 노드의 부모는 항상 담겨 있어 계층이 깨지지 않고,
 * 자식이 다 담기지 못한 노드에는 hiddenChildren 이 붙는다. total 은 상한 전의 전체 노드 수다.
 */
export function toWikiPageTree(rows: WikiPageRow[], opts: { rootId?: number; maxNodes?: number } = {}) {
  const ids = new Set(rows.map((r) => r.id));
  const byParent = new Map<number | null, WikiPageRow[]>();
  for (const r of rows) {
    const parent = r.parentId != null && ids.has(r.parentId) ? r.parentId : null;
    const siblings = byParent.get(parent);
    if (siblings) siblings.push(r);
    else byParent.set(parent, [r]);
  }
  const childrenOf = (parent: number | null) => (byParent.get(parent) ?? []).sort((a, b) => a.position - b.position);
  const rootParent = opts.rootId ?? null;
  // 너비 우선으로 담을 노드를 고른다 — 상한이 없으면 전부.
  const included = new Set<number>();
  const queue = [...childrenOf(rootParent)];
  const countAll = (parent: number | null): number => childrenOf(parent).reduce((n, c) => n + 1 + countAll(c.id), 0);
  const total = countAll(rootParent);
  for (let i = 0; i < queue.length && included.size < (opts.maxNodes ?? Infinity); i++) {
    included.add(queue[i].id);
    queue.push(...childrenOf(queue[i].id));
  }
  const build = (parent: number | null): WikiPageNode[] =>
    childrenOf(parent)
      .filter((r) => included.has(r.id))
      .map(({ id, title }) => {
        const children = build(id);
        const hidden = childrenOf(id).length - children.length;
        return { id, title, ...(children.length > 0 && { children }), ...(hidden > 0 && { hiddenChildren: hidden }) };
      });
  return { items: build(rootParent), total, truncated: included.size < total };
}

/**
 * 페이지 상세 → LLM 뷰. 마지막 수정자 updatedBy 는 숫자 사용자 ID 라 내보내지 않는다(#833, WP-353).
 * 서버 응답에 수정자 이름이 없고(WikiPageDetail 은 id 만), 수정 시각 updatedAt 으로 "언제" 는 알 수 있다 — 이름을 풀려면 id→사용자
 * 일괄 조회가 필요한데 공유 도구에는 없고(구성원 조회는 검색어 기준), 이 값을 입력으로 받는 도구도 없어 서버 필드를 늘리지 않고 뺀다.
 */
export function toWikiPageView(page: Record<string, unknown>, opts: { includeSource?: boolean } = {}) {
  // WP-3210: 수정 잠금 — 서버의 editLockedBy(숫자 ID)·editLockedAt·editLockedByName 을 editLocked·editLockedBy{id,name}·editLockedAt 으로 묶는다.
  // 서버가 잠금 필드를 주지 않으면(옛 응답) 키째 싣지 않는다.
  const base = omitKeys(page, 'updatedBy', 'html', 'editLockedBy', 'editLockedAt', 'editLockedByName');
  const view = 'editLockedBy' in page
    ? {
        ...base,
        editLocked: page.editLockedBy != null,
        editLockedBy: page.editLockedBy != null ? { id: page.editLockedBy, name: typeof page.editLockedByName === 'string' ? page.editLockedByName : null } : null,
        editLockedAt: typeof page.editLockedAt === 'string' ? page.editLockedAt : null,
      }
    : base;
  // WP-1307: HTML 문서는 body 가 원본에서 뽑은 글자다. 원본(html)은 최대 5MB 라 요청했을 때만, 상한까지만 싣는다.
  if (page.kind !== 'HTML' || !opts.includeSource || typeof page.html !== 'string') return view;
  return { ...view, ...capHtmlSource(page.html) };
}

/** HTML 원본을 글자 상한(MAX_HTML_SOURCE_CHARS)으로 자른다 — 넘으면 htmlTruncated 를 붙인다(통째 읽기·줄 범위 읽기가 같은 규칙을 쓴다, WP-2631). */
function capHtmlSource(html: string): { html: string; htmlTruncated?: true } {
  return html.length > MAX_HTML_SOURCE_CHARS ? { html: html.slice(0, MAX_HTML_SOURCE_CHARS), htmlTruncated: true } : { html };
}

type Raw = Record<string, unknown>;

/** 현재 본문(마크다운)을 읽는다 — 못 읽거나 본문이 글이 아니면 undefined. */
async function readBodyOrUndefined(client: WikiToolClient, pageId: number, wantVersion: number): Promise<string | undefined> {
  try {
    // 병합 기준 행을 남기지 않는 읽기(base:false) — changedLines 계산용 읽기가 서버 3-way 병합 기준을 어지럽히지 않게.
    const page = (await client.getWikiPage(pageId, { base: false })) as Raw;
    // 읽은 판이 호출자가 보낸 기준 판 V 일 때만 쓴다 — 아니면 그 사이 남의 수정이 「내 수정」으로 섞여 차이가 틀어진다.
    return typeof page.body === 'string' && page.version === wantVersion ? page.body : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 저장 응답 → 줄인 LLM 뷰(WP-2505): {pageId, version, url?, changedLines?} 만. 본문은 returnBody 일 때만.
 * url 은 서버 응답에 있을 때만 싣는다(MCP 는 주소를 만들지 않는다 — 노트 상세 응답에는 아직 url 이 없다).
 * 남의 수정이 섞였는지는 본문이 아니라 **판 번호**로 정한다 — 기준 판 V 에서 저장하면 응답 판은 V+1 이고, 그보다 크면 그사이 남의 저장이 있었다
 * (본문 비교는 동기화 서버가 블록으로 다시 직렬화한 표기 차이 때문에 혼자 고쳐도 거의 매번 달라진다).
 * baseVersion 을 모르면(update_wiki_page 에 version 이 없을 수 없지만 방어) 판정하지 않는다.
 */
function savedView(
  saved: Raw,
  opts: { baseVersion?: number; original?: string; submitted?: string; changedLines?: number; returnBody?: boolean; baseChanged?: boolean },
) {
  const version = saved.version as number;
  const merged = opts.baseVersion !== undefined && typeof version === 'number' && version > opts.baseVersion + 1;
  const savedBody = typeof saved.body === 'string' ? saved.body : undefined;
  const mergeDiff = merged && opts.original !== undefined && opts.submitted !== undefined && savedBody !== undefined ? buildMergeDiff(opts.original, opts.submitted, savedBody) : undefined;
  return {
    // returnBody 면 지금처럼 페이지 상세 전체(본문 포함)를 먼저 깔고, 아래 줄인 필드가 덮는다.
    ...(opts.returnBody && toWikiPageView(saved)),
    pageId: saved.id,
    version,
    ...(typeof saved.url === 'string' && { url: saved.url }),
    ...(opts.changedLines !== undefined && { changedLines: opts.changedLines }),
    ...(opts.baseChanged && { baseChanged: true }),
    ...(merged && { mergedWithOthers: true }),
    ...(mergeDiff ? { mergeDiff } : {}),
  };
}

/**
 * 본문의 html-embed 여는 펜스 수(WP-2628) — 닫는 펜스는 정보 문자열이 없어 세지 않는다. 줄 앞 접두(공백·인용 >·목록 기호·번호)는 bodyHasHtml 과 같게
 * 허용해(HTML_EMBED_FENCE) 인용·목록 안 HTML 블록도 센다. 마크다운 전체 파싱 없이 세는 근사치라 다른 코드 블록 안에 예시로 적힌 펜스도 센다 — 응답 요약용이다.
 */
function countHtmlEmbedBlocks(body: string): number {
  return (body.match(new RegExp(`${HTML_EMBED_FENCE}(?![\\w-])`, 'gm')) ?? []).length;
}

/**
 * 생성·되돌리기 응답 → 줄인 LLM 뷰(WP-2628): {pageId, spaceId?, parentId?, title?, version, url?, kind?, bodyLength?, htmlEmbedBlocks?, htmlLength?}.
 * AI 가 방금 보낸(또는 복원한) 문서를 한 벌 더 읽느라 토큰을 쓰지 않게 savedView(WP-2505)와 같은 방식으로 본문을 뺀다 — returnBody 면 페이지 상세를 먼저
 * 깔고 줄인 필드가 덮는다. 서버 응답에 없는 필드는 키째 뺀다. updatedBy(숫자 사용자 ID)는 어느 쪽에도 싣지 않는다(toWikiPageView 가 제거).
 */
function writtenPageView(page: Raw, opts: { returnBody?: boolean }): Raw {
  const body = typeof page.body === 'string' ? page.body : undefined;
  const embeds = countHtmlEmbedBlocks(body ?? '');
  return {
    ...(opts.returnBody && toWikiPageView(page)),
    pageId: page.id,
    ...(page.spaceId !== undefined && { spaceId: page.spaceId }),
    ...(page.parentId !== undefined && { parentId: page.parentId }),
    ...(page.title !== undefined && { title: page.title }),
    version: page.version,
    ...(typeof page.url === 'string' && { url: page.url }),
    ...(typeof page.kind === 'string' && { kind: page.kind }),
    ...(body !== undefined && { bodyLength: body.length }),
    ...(embeds > 0 && { htmlEmbedBlocks: embeds }),
    // HTML 문서(kind HTML)의 body 는 원본에서 뽑은 글자라 짧다 — 저장된 원본 크기를 따로 알려 「잘려 저장됐다」로 오해하지 않게 한다(원본 자체는 싣지 않는다).
    ...(page.kind === 'HTML' && typeof page.html === 'string' && { htmlLength: page.html.length }),
  };
}

/**
 * HTML 문서(kind HTML) 노트에 목차·제목 구역(section) 읽기나 section 수정을 쓸 때의 오류(WP-2498, WP-2631).
 * HTML 에는 마크다운 제목 구조가 없어 section 이 의미가 없다 — 대신 oldText/newText edits 나 includeSource+offset/limit 를 쓰게 안내한다.
 */
export const HTML_PAGE_EDIT_ERROR = 'HTML 노트는 목차·제목 구역 읽기와 section 수정이 안 됩니다 — oldText/newText edits 나 includeSource+offset/limit 를 쓰세요.';

/** 서버 Person{id,name} 목록 → 이름 목록. 숫자 사용자 ID(id)는 내보내지 않는다(#833) — 이름이 없으면 그 사람은 뺀다. */
function personNames(people: unknown): string[] {
  return (Array.isArray(people) ? (people as Raw[]) : []).flatMap((p) => (typeof p?.name === 'string' ? [p.name] : []));
}

/**
 * 판 기록 응답(WikiRevisionListResponse) → LLM 뷰(WP-357). 판마다 {version, editedAt, editors(이름), reason?, aiActor?(이름)} 만 싣는다 —
 * 숫자 사용자 ID(Person.id)·스냅샷 적재 시각(createdAt)·판 제목(복원은 제목을 건드리지 않는다)은 뺀다. 현재 판(current)은 페이지 자체의 version 과
 * 같아 싣지 않는다(복원 대상도 아니다). 최신 MAX_REVISIONS 건만 담고 넘치면 빠진 수를 알린다(서버 상한이 200건).
 */
export function toRevisionsView(raw: unknown): { revisions: Raw[]; revisionsOmitted?: number } {
  const all = ((raw as { items?: Raw[] } | null)?.items ?? []) as Raw[];
  // WP-3210: 잠금 켬/끔 기록(restorable=false)이 칸을 차지해 복원할 판이 밀려나지 않게, 칸 수는 복원할 수 있는 판으로만 센다 —
  // 잠금 기록은 남긴 마지막 판보다 새것만 함께 싣는다(최신순 목록이라 그 앞에 있는 것들).
  const restorable = all.filter((r) => r.restorable !== false);
  const kept = restorable.slice(0, MAX_REVISIONS);
  const omitted = restorable.length - kept.length;
  // 생략이 없으면 전부, 있으면 남긴 마지막 판의 목록 위치까지만(그보다 뒤의 잠금 기록은 오래된 것이라 뺀다).
  const items = omitted > 0 ? all.slice(0, all.indexOf(kept[kept.length - 1]) + 1) : all;
  const revisions = items.map((r) =>
    dropEmpty({
      version: r.version,
      editedAt: r.editedAt,
      reason: r.reason,
      // WP-3210: 수정 잠금 켬/끔 기록(reason EDIT_LOCK·EDIT_UNLOCK)은 restorable=false — version 이 실제 판과 겹칠 수 있어 복원에 쓰면 안 된다.
      ...(r.restorable === false && { restorable: false }),
      editors: personNames(r.editors),
      aiActor: (r.aiActor as Raw | null | undefined)?.name,
    }),
  );
  return { revisions, ...(omitted > 0 && { revisionsOmitted: omitted }) };
}

/**
 * 요약 응답(WikiPageSummaryState) → LLM 뷰(WP-357). 요약이 있으면 summary, 상태가 READY 가 아니면 summaryStatus(STALE = 이후 노트가 바뀜,
 * MISSING·TOO_SHORT·UNAVAILABLE = 요약 없음)만 싣는다. 버전·시각 필드는 페이지 version 과 겹치거나 판단에 쓸 데가 없어 뺀다.
 */
export function toSummaryView(raw: unknown): Raw {
  const r = (raw ?? {}) as Raw;
  return dropEmpty({ summary: r.summary, summaryStatus: r.status === 'READY' ? undefined : r.status });
}

/** 노트 도구(list_wiki_spaces/list_wiki_pages/search_wiki/get_wiki_page/list_wiki_backlinks/create_wiki_page/update_wiki_page/move_wiki_page/restore_wiki_revision). */
export function buildWikiTools(client: WikiToolClient, { allowUploadLink = true }: FileToolOptions = {}): SharedTool[] {
  // WP-2629: 파일 문서는 upload_file 로 스테이징한 fileId 로 넘기게 안내한다. 업로드 링크를 끈 판(AI Chat)에는 링크를 권하지 않는다.
  // 이 도구를 함께 받는 subagent 중 upload_file 이 없는 곳(calendar-agent 등)도 있어 「있으면」으로 안내한다(리뷰 지적 — 없는 도구를 권하지 않게).
  const fileSourceHelp = `A document you already have as a file: if upload_file is available, stage it (${allowUploadLink ? 'upload link or source' : 'source'}) and pass htmlFileId/bodyFileId instead of re-typing it.`;
  return [
    {
      name: 'list_wiki_spaces',
      app: 'wiki',
      kind: 'read',
      description:
        'Lists wiki spaces (노트) I can access (id = spaceId); mine is type PERSONAL ("내 노트").',
      inputSchema: z.object({}),
      async handler() {
        // 스페이스 소유자 ownerId 는 숫자 사용자 ID 라 내보내지 않는다(#833, WP-353) — 내 역할은 role 로 알 수 있다.
        return JSON.stringify(((await client.listWikiSpaces()) as Record<string, unknown>[]).map((space) => omitKeys(space, 'ownerId')));
      },
    },
    {
      name: 'list_wiki_pages',
      app: 'wiki',
      kind: 'read',
      description:
        'Returns a wiki space page tree {items, total, truncated?}: nodes {id (pageId), title, children?} in sidebar order, ' +
        `max ${MAX_WIKI_TREE_NODES} breadth-first. truncated: call again with a hiddenChildren node id as parentId; total counts ` +
        'all nodes (under parentId if given). If a parent has too many direct children, use search_wiki. Unexpanded: say only part was seen.',
      inputSchema: listWikiPagesInput,
      async handler(args) {
        const { spaceId, parentId } = listWikiPagesInput.parse(args);
        const rows = await client.listWikiPages(spaceId);
        if (parentId !== undefined && !rows.some((r) => r.id === parentId)) {
          throw new Error(`parentId ${parentId} 페이지가 이 스페이스(${spaceId})에 없습니다. list_wiki_pages 트리의 id 를 쓰세요.`);
        }
        const { items, total, truncated } = toWikiPageTree(rows, { rootId: parentId, maxNodes: MAX_WIKI_TREE_NODES });
        return JSON.stringify({ items, total, ...(truncated && { truncated: true }) });
      },
    },
    {
      name: 'search_wiki',
      app: 'wiki',
      kind: 'read',
      description:
        'Searches wiki pages (노트) by title and body text in spaces I can access (or one spaceId), newest edit first: {items, truncated?} (id = pageId), ' +
        `at most ${SEARCH_SERVER_CAP}. truncated: more may exist, no next page: refine the query or say the result is partial.`,
      inputSchema: searchWikiInput,
      async handler(args) {
        const { query, spaceId } = searchWikiInput.parse(args);
        const rows = (await client.searchWikiPages(query, spaceId)) as unknown[];
        // 서버가 상한에서 조용히 자르므로 그 수에 닿으면 잘렸을 수 있다고 본다.
        return JSON.stringify(truncatedView(rows, rows.length >= SEARCH_SERVER_CAP));
      },
    },
    {
      name: 'get_wiki_page',
      app: 'wiki',
      kind: 'read',
      description:
        'Returns a wiki page (노트) by pageId: Markdown body, version (for update_wiki_page), ' +
        'bodyFormat if it has HTML. includeSummary: stored AI summary (summaryStatus STALE = changed since, ' +
        'MISSING/TOO_SHORT/UNAVAILABLE = none). includeRevisions: latest 30 revisions (version is for restore_wiki_revision; restorable=false = lock log, never restore). editLocked = 수정 잠금 on. ' +
        'Long page: outline:true (headings+line counts), section:"## Title", offset/limit (1-based lines; HTML doc: with includeSource, source lines), ifVersion (unchanged:true if same).',
      inputSchema: getWikiPageDetailInput,
      async handler(args) {
        const { pageId, includeSummary, includeRevisions, includeSource, outline, section, offset, limit, ifVersion } = getWikiPageDetailInput.parse(args);
        const partial = outline || section !== undefined || offset !== undefined || limit !== undefined;
        // 옵션이 꺼져 있으면 추가 요청이 없다. 요약은 저장된 값을 읽기만 한다(GET — 생성은 POST 라 AI 호출이 없다).
        // 부분 읽기(outline·section·offset/limit)는 요약·판 기록을 싣지 않으므로 읽지 않는다 — 버려질 요청이고 그 실패가 부분 읽기를 깨뜨린다.
        const fetchExtras = () => Promise.all([
          includeSummary && !partial ? client.getWikiPageSummary(pageId) : undefined,
          includeRevisions && !partial ? client.listWikiRevisions(pageId) : undefined,
        ]);
        // WP-2506: ifVersion 을 준 읽기만 페이지를 먼저 읽어, 이미 가진 판이면 요약·판 기록 요청 없이 알리기만 한다. 안 준 읽기는 예전처럼 한꺼번에 읽어 왕복을 늘리지 않는다.
        const [page, early] = ifVersion !== undefined ? [await client.getWikiPage(pageId), undefined] : await Promise.all([client.getWikiPage(pageId), fetchExtras()]);
        const raw = page as Record<string, unknown>;
        if (ifVersion !== undefined && raw.version === ifVersion) return JSON.stringify({ unchanged: true, version: ifVersion });
        // WP-2631: HTML 문서는 목차·구역 읽기가 없다(마크다운 제목 구조가 아님). 줄 범위는 원본(includeSource)에서만 읽는다.
        if (raw.kind === 'HTML' && (outline || section !== undefined)) throw new Error(HTML_PAGE_EDIT_ERROR);
        const lineRange = offset !== undefined || limit !== undefined;
        if (lineRange && raw.kind === 'HTML') {
          if (!includeSource) throw new Error('HTML 문서는 includeSource 와 함께 offset/limit 으로 원본 줄 범위를 읽습니다(includeSource:true 를 주세요).');
          // 원본 줄 범위 응답: 자르기(MAX_HTML_SOURCE_CHARS) 전 원본 raw.html 에서 읽고, 뽑은 글자(body)·bodyFormat 은 싣지 않는다(bodyFormat 은 omitKeys 로 빼는 게 아니라 원본 응답에 없어서 빠진다).
          // 범위만 보려는 요청이라 토큰을 아끼고, 일부만 본 원본을 통째로 고치는 길로 이끌지 않는다. htmlTruncated 는 아래 capHtmlSource 가 범위 결과에 붙인다.
          // 원본이 없으면 빈 문서로 답하지 않는다 — 「0줄」을 믿고 원본 전체를 새로 쓰는 길로 가지 않게 edits 경로와 같은 오류로 알린다.
          if (typeof raw.html !== 'string') throw new Error('HTML 문서 원본을 읽지 못했습니다 — 잠시 뒤 다시 시도하세요.');
          const src = raw.html;
          const { totalLines, startLine, endLine, text: part } = readLineRange(src, offset ?? 1, limit ?? 200);
          // 한 줄로 압축된 큰 HTML 은 줄 범위도 통째일 수 있어 같은 글자 상한으로 자른다(htmlTruncated — 그 범위를 통째로 바꾸지 않게).
          // 20만 자 넘는 한 줄의 뒷부분은 줄 범위로도 읽을 수 없다 — 안내(WIKI_HTML_DOCUMENT_GUIDE)가 그 뒤를 약속하지 않고 본 부분으로 edits 만 하게 한다(WP-2631 리뷰 후속).
          return JSON.stringify({
            ...omitKeys(raw, 'updatedBy', 'html', 'body'),
            ...capHtmlSource(part),
            range: { startLine, endLine },
            totalLines,
            ...(totalLines > 0 && startLine > totalLines && { beyondEnd: true }),
          });
        }
        // ifVersion 을 준 읽기는 위에서 아직 안 읽었으니 여기서 읽는다(부분 읽기면 fetchExtras 가 빈 값을 돌려준다).
        const [summary, revisions] = early ?? (await fetchExtras());
        const view = toWikiPageView(raw, { includeSource });
        const text = typeof view.body === 'string' ? view.body : '';
        if (outline) {
          return JSON.stringify({ pageId, title: view.title, version: view.version, url: view.url, ...buildOutline(text) });
        }
        // 부분 읽기 응답은 bodyFormat(형식·편집 규칙)을 싣지 않는다 — 일부만 본 글을 통째로 고치는 길로 이끌지 않는다.
        if (section !== undefined) {
          const { startLine, endLine, text: part } = readSection(text, section);
          return JSON.stringify({ ...view, body: part, section: { startLine, endLine }, totalLines: buildOutline(text).totalLines });
        }
        if (offset !== undefined || limit !== undefined) {
          const { totalLines, startLine, endLine, text: part } = readLineRange(text, offset ?? 1, limit ?? 200);
          // offset 이 본문 끝을 넘으면 빈 본문이 「빈 노트」로 읽히지 않게 beyondEnd 로 알린다(빈 노트는 totalLines 0 이 이미 알려 주므로 붙이지 않는다).
          return JSON.stringify({ ...view, body: part, range: { startLine, endLine }, totalLines, ...(totalLines > 0 && startLine > totalLines && { beyondEnd: true }) });
        }
        return JSON.stringify({
          ...view,
          // WP-1243: HTML 이 든 본문에만 형식·편집 규칙을 함께 준다 — 고치기 전에 반드시 읽는 응답이라 여기서 알린다.
          // HTML 문서(WP-1307)의 body 는 뽑은 글자라 해당 없다.
          ...(view.kind !== 'HTML' && bodyHasHtml(view.body) && { bodyFormat: WIKI_BODY_FORMAT_GUIDE }),
          // WP-1307: HTML 문서 안내는 정의 대신 응답에 싣는다 — 정의 크기 상한(DEFINITION_TOKEN_CAP)을 아끼고, HTML 문서를 읽었을 때만 비용이 든다.
          ...(view.kind === 'HTML' && { bodyFormat: WIKI_HTML_DOCUMENT_GUIDE }),
          ...(includeSummary && toSummaryView(summary)),
          ...(includeRevisions && toRevisionsView(revisions)),
        });
      },
    },
    {
      name: 'list_wiki_backlinks',
      app: 'wiki',
      kind: 'read',
      description:
        'Lists pages I can see that link to this wiki page (backlinks).',
      inputSchema: getWikiPageInput,
      async handler(args) {
        const { pageId } = getWikiPageInput.parse(args);
        return JSON.stringify(await client.getWikiBacklinks(pageId));
      },
    },
    {
      name: 'list_my_wiki_pages',
      app: 'wiki',
      kind: 'read',
      description:
        'Lists wiki pages I recently opened/edited (view recent, newest first) or starred (view starred), across spaces, as {items, hasMore?, nextCursor?}. ' +
        'If hasMore, pass nextCursor as cursor, or say the list is partial.',
      inputSchema: listMyWikiPagesInput,
      async handler(args) {
        const { view, cursor } = listMyWikiPagesInput.parse(args);
        // 서버 nextCursor 를 그대로 이어 읽기 값으로 싣는다(없으면 hasMore·nextCursor 키 없음 = 끝).
        if (view === 'recent') {
          const page = await client.listRecentWikiPages(cursor ?? undefined);
          const items = page.items.map((r) => ({ ...wikiPageRowView(r), lastAction: r.lastAction, lastAt: toSeoulIso(r.lastAt) }));
          return JSON.stringify(cursorPageView(items, page));
        }
        const page = await client.listStarredWikiPages(cursor ?? undefined);
        const items = page.items.map((r) => ({ ...wikiPageRowView(r), starredAt: toSeoulIso(r.starredAt) }));
        return JSON.stringify(cursorPageView(items, page));
      },
    },
    {
      name: 'create_wiki_page',
      app: 'wiki',
      kind: 'write',
      hints: { destructive: false, idempotent: false },
      description:
        'Creates a wiki page in spaceId, under parentId or top level; returns pageId, version, body summary (returnBody:true: page). Optional ' +
        'body (Markdown) or html: an HTML artifact kept whole as one html-embed block (<title> = default title). Or convert it: static ' +
        'parts to Markdown, page CSS in one <style data-wp-style>, script/canvas parts as html-embed blocks. ' +
        'asDocument: HTML document page. ' +
        fileSourceHelp +
        LINK_RULE_WIKI,
      inputSchema: createWikiPageInput,
      async handler(args) {
        const input = createWikiPageInput.parse(args);
        const { spaceId, title, parentId, asDocument, returnBody } = input;
        assertSingleSource(input);
        if (asDocument && input.html === undefined && input.htmlFileId === undefined) {
          throw new Error('asDocument 는 html 또는 htmlFileId 와 함께(body 없이) 줍니다.');
        }
        // 파일은 페이지를 만들기 전에 읽는다 — 읽기 실패면 아무것도 만들지 않는다.
        const { body, html } = await resolveSource(client, input);
        const content = resolveBody(body, html);
        const pageTitle = title ?? (html !== undefined ? htmlDocumentTitle(html) : undefined);
        if (!pageTitle) {
          throw new Error('title 이 필요합니다(html 에 <title> 이 없으면 title 을 주세요).');
        }
        // WP-1307: HTML 문서 페이지는 만들면서 원본을 함께 넣는다(한 번의 요청).
        if (asDocument && html !== undefined) {
          return JSON.stringify(writtenPageView((await client.createWikiHtmlPage(spaceId, { parentId: parentId ?? null, title: pageTitle, html })) as Raw, { returnBody }));
        }
        // WP-2628: 생성 응답의 id·version 은 원시 응답에서 읽고, 돌려주는 뷰는 줄인 writtenPageView 로 만든다.
        const created = (await client.createWikiPage(spaceId, { parentId: parentId ?? null, title: pageTitle })) as Raw;
        if (!content) {
          return JSON.stringify(writtenPageView(created, { returnBody }));
        }
        // 서버 생성 API 는 제목만 받는다 — 생성 응답의 version(서버가 기준본을 남긴다)으로 곧바로 본문을 저장한다.
        try {
          return JSON.stringify(writtenPageView((await client.updateWikiPage(created.id as number, { version: created.version as number, body: content })) as Raw, { returnBody }));
        } catch (e) {
          // 페이지는 이미 만들어졌다 — 다시 만들지 않고 update_wiki_page 로 본문만 넣게 알린다.
          const reason = e instanceof Error ? e.message : String(e);
          throw new Error(`페이지(pageId ${String(created.id)})는 만들었지만 본문 저장에 실패했습니다: ${reason} — 새로 만들지 말고 update_wiki_page 로 본문을 저장하세요.`);
        }
      },
    },
    {
      name: 'update_wiki_page',
      app: 'wiki',
      kind: 'write',
      // body·html 은 전체 대체(3-way 병합), edits 는 같은 edits 를 다시 보내면 oldText 가 이미 바뀌어 찾지 못함 오류가 나므로 멱등이 아니다.
      // AI 적용은 매번 이전 판 스냅샷을 남기고, 기준본이 만료되면 409 라 멱등으로 보지 않는다.
      hints: { destructive: true, idempotent: false },
      description:
        'Edits a wiki page: title and/or body; omitted fields stay. Rejected if 수정 잠금 on (editLocked; ask a human). For one spot use edits (no whole body sent or returned); only to rewrite everything use ' +
        'body (replaces the whole Markdown document) or html (HTML-document notes) - exactly one of body/html/edits (or bodyFileId/htmlFileId for a file; HTML-document notes also take edits with {oldText,newText} only, no section/fileIds). edits (max 50) apply in order to the current body, all-or-nothing: ' +
        '{oldText,newText} must match exactly once (else add context); {section:"## Title",content} replaces that heading through the next same-or-higher heading. ' +
        'body/html/file ids need version (from get_wiki_page or the last save; others\' later edits merge in, this request wins on overlap; 409: not in history, HTML doc or newer: re-read and reapply); ' +
        'for edits version is optional (baseChanged if it differs). Copy untouched blocks and HTML byte-for-byte from get_wiki_page (no rewording; see its bodyFormat). ' +
        'Returns {version,changedLines}; mergedWithOthers(+mergeDiff for edits) if others saved meanwhile; returnBody:true for the page. ' +
        'fileIds: files staged by upload_file; put each result url in the text: images ![alt](url), others [file name](url) (files[].isImage). ' +
        fileSourceHelp +
        LINK_RULE_WIKI,
      inputSchema: updateWikiPageInput,
      async handler(args) {
        const { pageId, version, fileIds, edits, returnBody, title, bodyFileId, htmlFileId, ...given } = updateWikiPageInput.parse(args);
        // WP-1307: HTML 문서는 원본을 통째로 바꾼다 — 이미지 첨부와 섞지 않는다(파일을 읽기 전에 막는다).
        if ((given.html !== undefined || htmlFileId !== undefined) && fileIds?.length) {
          throw new Error('html·htmlFileId 는 fileIds 와 함께 줄 수 없습니다. HTML 문서는 원본 하나로 전체를 바꿉니다.');
        }
        // WP-2629: 파일 출처는 첨부 묶기·저장 전에 먼저 읽는다 — 읽기 실패면 아무것도 바꾸지 않는다. 출처 배타는 스키마(superRefine)가 막았다.
        const { body, html } = await resolveSource(client, { body: given.body, html: given.html, bodyFileId, htmlFileId });
        if (html !== undefined) {
          const savedHtml = (await client.saveWikiHtml(pageId, { version: version as number, ...(title !== undefined && { title }), html })) as Raw;
          return JSON.stringify(savedView(savedHtml, { returnBody }));
        }
        // 현재 본문을 읽어 edits 를 적용한 결과(WP-2505) — 읽은 판 번호로 저장해 그사이 들어온 다른 곳 수정은 서버가 3-way 병합한다.
        let saveBody = body;
        let saveVersion = version;
        let editsCtx: { original: string; baseChanged: boolean; changedLines: number } | undefined;
        if (edits !== undefined) {
          const page = (await client.getWikiPage(pageId)) as Raw;
          if (page.kind === 'HTML') {
            // WP-2631: HTML 문서는 원본 html 전체에 찾아 바꾸기만 적용한다(마크다운 제목 구조·첨부·3-way 병합이 없다).
            if (edits.some((e) => 'section' in e)) {
              throw new Error('HTML 문서는 {oldText,newText} edits 만 됩니다 — section 은 쓸 수 없습니다. 저장하지 않았습니다.');
            }
            if (fileIds?.length) {
              throw new Error('HTML 문서 edits 는 fileIds 와 함께 줄 수 없습니다. 저장하지 않았습니다.');
            }
            // 검색 대상은 API 의 전체 html — get_wiki_page 의 20만 자 잘림 보기가 아니다.
            if (typeof page.html !== 'string') {
              throw new Error('HTML 문서 원본을 읽지 못했습니다 — 잠시 뒤 다시 시도하세요. 저장하지 않았습니다.');
            }
            const originalHtml = page.html;
            const readHtmlVersion = page.version as number;
            const htmlBaseChanged = version !== undefined && version !== readHtmlVersion;
            // 못 찾으면 원본을 다시 읽게 안내한다 — get_wiki_page 기본 응답의 body 는 뽑은 글자라 oldText 를 맞출 수 없다.
            // 위에서 section 을 거절했으니 찾아 바꾸기만 남는다 — 적용·줄 세기가 같은 좁힌 값을 쓴다.
            const htmlEdits = edits as { oldText: string; newText: string }[];
            const newHtml = applyWikiEdits(originalHtml, htmlEdits, {
              rereadHint: 'get_wiki_page 에 includeSource:true(큰 문서면 offset/limit 도)를 줘 HTML 원본을 다시 읽고 맞춰 보세요',
            });
            // 결과가 같고 제목도 없으면 저장하지 않는다 — 판을 올리지 않고 changedLines 0.
            if (newHtml === originalHtml && title === undefined) {
              return JSON.stringify(savedView(page, { changedLines: 0, returnBody, baseChanged: htmlBaseChanged }));
            }
            // 읽은 판으로 저장한다 — 그사이 바뀌었거나 잠겨 있으면 서버가 409(HTML_LOCKED 포함)로 막고, 그 오류는 그대로 전한다.
            const savedHtmlEdit = (await client.saveWikiHtml(pageId, {
              version: readHtmlVersion,
              ...(title !== undefined && { title }),
              html: newHtml,
            })) as Raw;
            return JSON.stringify(
              savedView(savedHtmlEdit, { changedLines: newHtml === originalHtml ? 0 : countEditLines(htmlEdits), returnBody, baseChanged: htmlBaseChanged }),
            );
          }
          if (typeof page.body !== 'string') throw new Error('노트 본문을 읽지 못했습니다 — 잠시 뒤 다시 시도하세요. 저장하지 않았습니다.');
          const original = page.body;
          const readVersion = page.version as number;
          const baseChanged = version !== undefined && version !== readVersion;
          const narrowed = edits as Parameters<typeof applyWikiEdits>[1];
          // WP-2668: 적용과 세기를 한 번에 — 전체 diff 로 세되, 긴 노트에서 상한을 넘어 한 덩어리로 떨어지면 edit 마다 센 합을 쓴다.
          const { text: submitted, changedLines } = applyWikiEditsWithCount(original, narrowed) /* superRefine 이 한 쌍만 채워짐을 보장한다 — zod transform 은 JSON 스키마가 되지 않아 캐스트로 좁힌다 */;
          // 결과가 같고 제목·첨부도 없으면 저장하지 않는다 — 판을 올리지 않고 changedLines 0 으로 알린다.
          if (submitted === original && title === undefined && !fileIds?.length) {
            return JSON.stringify(savedView(page, { changedLines: 0, returnBody, baseChanged }));
          }
          saveBody = submitted;
          saveVersion = readVersion;
          editsCtx = { original, baseChanged, changedLines };
        } else if (saveVersion === undefined) {
          // 제목만 바꾸는데 기준 판을 안 줬다 — 현재 판을 읽어 쓴다(제목은 본문과 병합할 것이 없다).
          saveVersion = (await client.getWikiPage(pageId, { base: false }) as Raw).version as number;
        }
        // WP-424: 첨부는 본문 저장 전에 묶는다 — 본문 저장이 참조된 첨부를 영구화하므로 순서가 바뀌면 첨부가 만료로 지워진다.
        // 클레임이 실패하면(만료·크기 초과 등) 본문을 저장하지 않고 오류를 그대로 전한다. edits 가 맞지 않았으면 여기까지 오지 않아 묶지도 않는다.
        // 본문 읽기(changedLines 용)는 부작용이 없어 첨부 묶기와 동시에 한다 — 읽기 실패는 undefined 라 저장을 막지 않는다.
        const [claimed, bodyOriginal] = await Promise.all([
          fileIds?.length ? client.claimWikiImages(pageId, fileIds) : undefined,
          editsCtx || body === undefined ? undefined : readBodyOrUndefined(client, pageId, saveVersion as number),
        ]);
        const original = editsCtx?.original ?? bodyOriginal;
        const saved = (await client.updateWikiPage(pageId, {
          version: saveVersion as number,
          ...(saveBody !== undefined && { body: saveBody }),
          ...(title !== undefined && { title }),
        })) as Raw;
        const view = savedView(saved, {
          baseVersion: saveVersion,
          original,
          submitted: saveBody,
          changedLines: editsCtx
            ? editsCtx.changedLines
            : original !== undefined && saveBody !== undefined ? countChangedLines(original, saveBody) : undefined,
          returnBody,
          baseChanged: editsCtx?.baseChanged,
        });
        return JSON.stringify(claimed ? { ...view, ...toClaimedAttachmentsView(claimed) } : view);
      },
    },
    {
      name: 'restore_wiki_revision',
      app: 'wiki',
      kind: 'write',
      // 본문을 그 판으로 덮어쓴다(제목은 그대로). 복원 직전 본문은 RESTORE 사유로 남아 되돌릴 수 있고, 동기화 서버 경로는 호출마다 판이 남을 수 있어 멱등으로 보지 않는다.
      hints: { destructive: true, idempotent: false },
      description:
        'Restores a wiki page body to a revision (version from includeRevisions, not restorable=false); title stays; rejected if 수정 잠금 on (editLocked); prior ' +
        'body kept as a revision. Returns pageId, version, body summary (returnBody:true: page).',
      inputSchema: restoreWikiRevisionInput,
      async handler(args) {
        const { pageId, version, returnBody } = restoreWikiRevisionInput.parse(args);
        return JSON.stringify(writtenPageView((await client.restoreWikiRevision(pageId, version)) as Raw, { returnBody }));
      },
    },
    {
      name: 'move_wiki_page',
      app: 'wiki',
      kind: 'write',
      hints: { destructive: true, idempotent: true },
      description:
        'Moves a wiki page with its subpages within its space (not under itself). parentId: new parent pageId, null = top level. position: sibling ' +
        'index (0 = first, omit = last).',
      inputSchema: moveWikiPageInput,
      async handler(args) {
        const { pageId, parentId, position } = moveWikiPageInput.parse(args);
        await client.moveWikiPage(pageId, { parentId, position: position ?? APPEND_POSITION });
        return 'ok';
      },
    },
  ];
}
