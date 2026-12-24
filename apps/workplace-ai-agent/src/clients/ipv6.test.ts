// WP-3492: IPv6 풀기 — 표기가 달라도 같은 묶음으로 풀고, 풀 수 없으면 null 을 준다(부르는 가드는 null 이면 막는다).
import { describe, expect, it } from 'vitest';

import { mappedIpv4, parseV6 } from './ipv6.js';

describe('parseV6', () => {
  it('축약·점 표기·대문자·줄이지 않은 표기를 같은 묶음으로 푼다', () => {
    const groups = [0, 0, 0, 0, 0, 0xffff, 0x0a00, 5];
    for (const ip of ['::ffff:a00:5', '::ffff:10.0.0.5', '::FFFF:A00:5', '0:0:0:0:0:ffff:a00:5']) {
      expect(parseV6(ip), ip).toEqual(groups);
    }
  });

  it('형식이 틀리거나 zone(%eth0)이 붙으면 null', () => {
    for (const ip of ['1:2:3', '1::2::3', '::12345', '::ffff:10.0.0.5%1', 'fe80::1%eth0']) {
      expect(parseV6(ip), ip).toBeNull();
    }
  });
});

describe('mappedIpv4', () => {
  it('매핑 주소면 안의 IPv4, 아니면 null', () => {
    expect(mappedIpv4([0, 0, 0, 0, 0, 0xffff, 0xa9fe, 0xa9fe])).toBe('169.254.169.254');
    expect(mappedIpv4([0x2606, 0x4700, 0, 0, 0, 0xffff, 0x0a00, 5])).toBeNull();
  });
});
