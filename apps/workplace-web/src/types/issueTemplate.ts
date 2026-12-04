// 이슈 템플릿(WP-2310) 타입 — 백엔드 IssueTemplateResponse·SaveIssueTemplateRequest 와 1:1.

import type { IssuePriority } from './issue';
import type { LabelSummary } from './label';

// 템플릿을 만든 사람 요약(WP-2355) — 숫자 id 는 없다. kind 는 사람/AI 구분.
export interface IssueTemplateCreator {
  username: string;
  name: string;
  kind: 'HUMAN' | 'AGENT';
}

// 템플릿 단건 응답 — 설정 절과 새 이슈 창이 함께 쓴다. labels 는 기본 라벨.
export interface IssueTemplateResponse {
  id: number;
  projectId: number;
  typeId: number;
  name: string;
  body: string;
  defaultPriority: IssuePriority | null;
  isDefault: boolean;
  position: number;
  labels: LabelSummary[];
  // 만든 사람 — 이전 데이터·탈퇴자는 null(WP-2355).
  createdBy: IssueTemplateCreator | null;
  // 호출자가 이 템플릿을 고치고 지울 수 있는가 — 서버가 OWNER·ADMIN 또는 만든 구성원에게 true 로 준다.
  viewerCanManage: boolean;
}

// 추가·고치기 요청 본문. typeId 는 추가할 때만 쓰인다(고칠 때 유형은 옮기지 않는다).
export interface IssueTemplateMutationBody {
  typeId?: number;
  name: string;
  body: string;
  defaultPriority: IssuePriority | null;
  isDefault: boolean;
  labelIds: number[];
}

// 템플릿 이름·본문 길이 상한 — 서버 SaveIssueTemplateRequest 와 같다.
export const TEMPLATE_NAME_MAX = 60;
export const TEMPLATE_BODY_MAX = 20000;
