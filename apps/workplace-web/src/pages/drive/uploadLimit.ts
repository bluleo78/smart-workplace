/**
 * 드라이브 업로드 전 사전 검사 상한.
 *
 * 드라이브는 형식과 무관하게 파일당 1GB(WP-2600) — 서버 DriveUploadLimits 와 같은 값이다.
 * 한 값으로 미리 막아, 상한을 넘는 파일을 끝까지 올린 뒤에야 거절되는 일을 없앤다.
 */

import { formatStorageSize } from '@/lib/formatters'

const MB = 1024 * 1024

/** 드라이브 파일당 업로드 상한(GB 단위) — 바이트 상수와 안내 문구를 한 값에서 만든다. */
const DRIVE_MAX_UPLOAD_GB = 1
/** 드라이브 파일당 업로드 상한 — 서버 DriveUploadLimits 와 같다. */
export const DRIVE_MAX_UPLOAD_BYTES = DRIVE_MAX_UPLOAD_GB * 1024 * MB
/**
 * 상한 안내 문구 — 업로드 패널 실패 행·드라이브 사이드바·빈 폴더 안내가 함께 쓴다.
 * WP-3129: 사이드바 저장 공간과 같은 포매터로 만들어 「숫자 공백 단위」 표기(1 GB)가 한곳에서 정해진다.
 */
export const DRIVE_UPLOAD_LIMIT_TEXT = `파일당 최대 ${formatStorageSize(DRIVE_MAX_UPLOAD_BYTES)}`
