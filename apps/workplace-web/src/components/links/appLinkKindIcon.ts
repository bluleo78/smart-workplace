// 앱 링크 종류별 아이콘 — 읽기 화면·메일 칩(AppLinkChipLabel)과 노트 칩(wikiAppLinkChips)이 함께 쓴다.
// 노트 편집기 모듈에 두지 않는다 — 읽기 화면이 아이콘 하나 때문에 TipTap/ProseMirror 를 끌어오지 않게(entryBundle.test).
import { CalendarDays, ClipboardList, File as FileIcon, FileText, Folder, HardDrive, type LucideIcon, Mail, MessageSquare, SquareKanban } from 'lucide-react'

import type { AppLink } from '@/lib/appLinks'

/** 종류별 아이콘 — 채팅 카드(AppLinkCard)의 아이콘과 같은 lucide 컴포넌트다(WP-1185). */
export const APP_LINK_KIND_ICON: Record<AppLink['kind'], LucideIcon> = {
  ISSUE: SquareKanban,
  PAGE: FileText,
  FILE: FileIcon,
  // 드라이브 폴더·공간 첫 화면(WP-1536) — 채팅 카드와 같은 아이콘.
  FOLDER: Folder,
  DRIVE_SPACE: HardDrive,
  MESSAGE: MessageSquare,
  EVENT: CalendarDays,
  MAIL: Mail,
  // 드라이브 공유 링크(WP-1474) — 파일 칩과 같은 아이콘.
  SHARE: FileIcon,
  // 게시판 글(WP-3168) — 게시판 메뉴·채팅 카드와 같은 아이콘.
  BOARD_POST: ClipboardList,
}
