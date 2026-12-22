import { describe, expect, it } from 'vitest'

import { DRIVE_MAX_UPLOAD_BYTES, DRIVE_UPLOAD_LIMIT_TEXT } from './uploadLimit'

const GB = 1024 * 1024 * 1024

describe('드라이브 업로드 사전 검사 상한(WP-2600: 형식과 무관하게 파일당 1GB)', () => {
  it('상한은 1GB 이고 안내 문구도 같은 값이다', () => {
    expect(DRIVE_MAX_UPLOAD_BYTES).toBe(GB)
    expect(DRIVE_UPLOAD_LIMIT_TEXT).toBe('파일당 최대 1 GB')
  })
})
