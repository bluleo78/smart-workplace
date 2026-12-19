// src/wiki-edit-input.ts — 노트 부분 수정(edits) 한 항목의 입력 스키마. wiki-tools.ts(update_wiki_page)와 schemas.ts(update_issue bodyEdits)가
// 함께 쓰는데, schemas.ts 가 wiki-tools.ts 를 가져가면 순환 import 가 되므로 의존이 없는 이 파일로 따로 둔다(WP-3059).
import { z } from 'zod';

/** update_wiki_page 의 edits 상한(WP-2498 「내가 정한 것」). */
export const WIKI_EDITS_MAX = 50;
/**
 * edits 한 개 — 찾아 바꾸기(oldText+newText) 또는 섹션 교체(section+content) 중 하나만. 두 모양을 z.union 으로 두면 외부 MCP 클라이언트가
 * 싫어하는 anyOf 가 되고 정의 크기도 커져, 선택 칸 네 개를 한 객체에 두고 한 쌍만 채웠는지 검사한다.
 */
export const wikiEditItem = z
  .object({
    oldText: z.string().optional(),
    newText: z.string().optional(),
    section: z.string().optional(),
    content: z.string().optional(),
  })
  .superRefine((e, ctx) => {
    const replace = e.oldText !== undefined || e.newText !== undefined;
    const section = e.section !== undefined || e.content !== undefined;
    if (replace === section) {
      ctx.addIssue({ code: 'custom', message: '한 edit 은 {oldText,newText} 또는 {section,content} 중 하나만 채웁니다.' });
    } else if (replace && (e.oldText === undefined || e.newText === undefined)) {
      ctx.addIssue({ code: 'custom', message: 'oldText 와 newText 를 함께 넣습니다.' });
    } else if (section && (e.section === undefined || e.content === undefined)) {
      ctx.addIssue({ code: 'custom', message: 'section 과 content 를 함께 넣습니다.' });
    }
  });
