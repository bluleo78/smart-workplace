// 이슈 채팅 메시지 시각(WP-2709) — 오늘·어제 판정과 시각이 기기(브라우저 로컬) 기준인지. vitest 기본 TZ=Asia/Seoul 아래서는 기기=KST 이고,
// 다른 시간대 재현은 아래 「브라우저가 UTC 시간대일 때」 케이스가 TZ=UTC 로 재현한다(WP-2431, E2E 에서 이관).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { formatChatTimestamp } from './formatChatTimestamp';

// KST 2026-10-23 01:30 = UTC 2026-10-22 16:30 — UTC 날짜와 KST 날짜가 다른 순간.
const NOW = new Date('2026-10-22T16:30:00Z');

describe('formatChatTimestamp', () => {
  it('기본 TZ=KST 아래서 오늘이면 시각(HH:mm)', () => {
    expect(formatChatTimestamp('2026-10-22T16:28:00Z', NOW)).toBe('01:28');
  });

  it('기본 TZ=KST 아래서 어제면 「어제 HH:mm」 — UTC 로는 같은 날이어도', () => {
    expect(formatChatTimestamp('2026-10-22T14:50:00Z', NOW)).toBe('어제 23:50');
  });

  it('기본 TZ=KST 아래서 그 전이면 월·일', () => {
    expect(formatChatTimestamp('2026-10-20T15:10:00Z', NOW)).toBe('10월 21일');
  });

  it('서버 LocalDateTime(타임존 없음)은 UTC 로 읽는다', () => {
    expect(formatChatTimestamp('2026-10-22T16:28:00', NOW)).toBe('01:28');
  });

  it('무효 입력이면 빈 문자열', () => {
    expect(formatChatTimestamp('nope', NOW)).toBe('');
  });
});

// WP-2709 — 브라우저 시간대가 한국 밖(UTC)이어도 시각·오늘/어제 경계는 기기(UTC) 기준이다.
// KST 고정이던 시절엔 같은 입력이 KST 로 바뀌어 기기와 다른 시각·날짜를 가리켰다(WP-833).
describe('formatChatTimestamp — 브라우저가 UTC 시간대일 때', () => {
  const originalTz = process.env.TZ;
  beforeEach(() => {
    process.env.TZ = 'UTC';
  });
  afterEach(() => {
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
  });

  it('UTC 16:28Z 는 KST 01:28 이 아니라 브라우저 로컬(16:28)이다', () => {
    expect(new Date('2026-10-22T16:28:00Z').getHours()).toBe(16); // 전제: 로컬이 실제로 UTC
    expect(formatChatTimestamp('2026-10-22T16:28:00Z', NOW)).toBe('16:28');
  });
  it('오늘/어제 경계도 기기(UTC) 날짜로 잡는다 — KST 로면 어제 23:50', () => {
    expect(formatChatTimestamp('2026-10-22T14:50:00Z', NOW)).toBe('14:50');
    expect(formatChatTimestamp('2026-10-20T15:10:00Z', NOW)).toBe('10월 20일'); // KST 로면 10월 21일
  });
});
