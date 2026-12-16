// src/show-as.ts — 일정 「표시 형식」(WP-2928) 값 목록·타입·zod 스키마의 단일 출처.
// tool-client.ts(요청 본문 타입)와 calendar-tools.ts(도구 입력 스키마)가 서로를 가져오면 순환이 되므로 둘 다 이 잎(leaf) 모듈만 가져온다.
import { z } from 'zod';

/** 서버 ShowAs·Microsoft Graph showAs 와 같은 다섯 값. 기본은 busy. */
export const SHOW_AS_VALUES = ['free', 'workingElsewhere', 'tentative', 'busy', 'oof'] as const;
export type ShowAs = (typeof SHOW_AS_VALUES)[number];

/** 표시 형식 입력 스키마 — 다섯 값 밖은 거절한다. create·update 도구와 ai-agent 확인 카드 입력이 같이 쓴다. */
export const showAsSchema = z.enum(SHOW_AS_VALUES);
