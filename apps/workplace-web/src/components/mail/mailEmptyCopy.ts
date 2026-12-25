/**
 * 메일 사이드바(MailSidebar)와 본문 빈 상태(MailInboxPage)가 공유하는 계정 없음 안내 및 설정 이동 문구 상수.
 * 두 화면의 문구와 링크/버튼 라벨이 다시 갈라지지 않도록 단일 출처(SSOT)로 관리한다(WP-3140).
 */

import { LIST_PAUSED_DESCRIPTION } from '@/hooks/useNextPageRequest'

/** 연결된 메일 계정이 없을 때 사이드바와 본문 빈 상태에 공통으로 표시하는 제목. */
export const MAIL_NO_ACCOUNT_TITLE = '연결된 메일 계정이 없습니다'

/** 연결된 메일 계정이 없을 때 `/settings/mail`로 이동하는 링크·버튼 라벨. */
export const MAIL_CONNECT_ACCOUNT_LABEL = '메일 계정 연결'

/** 받은 적 없는 목록이 끊겨 멈췄을 때 본문 안내의 설명(WP-3473) — 제목은 LIST_PAUSED_LABEL. */
export const MAIL_PAUSED_DESCRIPTION = LIST_PAUSED_DESCRIPTION

/** 이미 1개 이상의 메일 계정이 연결되어 있을 때 사이드바 하단에 표시하는 설정 이동 링크 라벨. */
export const MAIL_MANAGE_ACCOUNTS_LABEL = '계정 관리'
