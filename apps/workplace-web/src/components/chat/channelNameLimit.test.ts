import { describe, expect, it } from 'vitest';

import { CHANNEL_NAME_MAX, channelNameLength, isChannelNameTooLong } from './channelNameLimit';

/** 채널 이름 길이 한도(WP-2582) — trim 한 이름 기준 80자. */
describe('channelNameLimit', () => {
  it('한도는 80자다', () => {
    expect(CHANNEL_NAME_MAX).toBe(80);
  });
  it('80자는 허용, 81자는 초과', () => {
    expect(isChannelNameTooLong('a'.repeat(80))).toBe(false);
    expect(isChannelNameTooLong('a'.repeat(81))).toBe(true);
  });
  it('앞뒤 공백은 길이에 세지 않는다', () => {
    expect(channelNameLength('  abc  ')).toBe(3);
    expect(isChannelNameTooLong(' ' + 'a'.repeat(80) + ' ')).toBe(false);
  });
  it('빈 문자열은 0', () => {
    expect(channelNameLength('')).toBe(0);
  });
  it('서버 정규화 기준으로 센다 — NFD 한글 80자는 NFC 로 합쳐져 허용, 제어·양방향 문자는 세지 않는다', () => {
    const nfd = '가'.normalize('NFD').repeat(80);
    expect(nfd.length).toBeGreaterThan(80);
    expect(isChannelNameTooLong(nfd)).toBe(false);
    expect(channelNameLength('a\u202Eb')).toBe(2);
    expect(channelNameLength('a\nb')).toBe(3);
    expect(channelNameLength('\u200Bab\u200B')).toBe(2);
  });
  it('한글 80자는 허용', () => {
    expect(isChannelNameTooLong('가'.repeat(80))).toBe(false);
    expect(isChannelNameTooLong('가'.repeat(81))).toBe(true);
  });
});
