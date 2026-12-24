// WP-596: 모델 서버 주소 SSRF 가드 — 내부 대역 판정·IP 리터럴 차단·운영자 허용 목록·접속 직전 DNS 가드.
import { afterEach, describe, expect, it } from 'vitest';

import {
  assertModelHostAllowed,
  BlockedModelHostError,
  guardedLookup,
  isInternalAddress,
} from './model-url-guard.js';

afterEach(() => {
  delete process.env.MODEL_URL_ALLOWED_HOSTS;
});

describe('isInternalAddress', () => {
  it('루프백·사설·링크로컬(메타데이터)·CGNAT·미지정·멀티캐스트는 내부', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.10', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1']) {
      expect(isInternalAddress(ip), ip).toBe(true);
    }
  });

  it('IPv6 루프백·ULA·링크로컬·IPv4 매핑·NAT64 는 내부', () => {
    for (const ip of ['::1', '::', 'fd00::1', 'fc12::5', 'fe80::1', '::ffff:127.0.0.1', '::ffff:169.254.169.254', '64:ff9b::7f00:1']) {
      expect(isInternalAddress(ip), ip).toBe(true);
    }
  });

  it('루프백·미지정·NAT64·ULA 는 줄이지 않은 표기여도 내부', () => {
    for (const ip of ['0:0:0:0:0:0:0:1', '0:0:0:0:0:0:0:0', '64:ff9b:0:0:0:0:a00:5', 'FD00:0:0:0:0:0:0:1', 'febf::1', 'ff02::1', 'fe80::1%eth0']) {
      expect(isInternalAddress(ip), ip).toBe(true);
    }
  });

  it('공인 주소는 내부가 아니다', () => {
    for (const ip of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
      expect(isInternalAddress(ip), ip).toBe(false);
    }
  });

  it('IPv4 매핑은 16진·줄이지 않은·대문자 표기도 안의 IPv4 로 판정한다', () => {
    for (const ip of ['::ffff:a9fe:a9fe', '::ffff:a00:5', '::ffff:7f00:1', '::ffff:6440:1', '0:0:0:0:0:ffff:a9fe:a9fe', '::FFFF:A00:5']) {
      expect(isInternalAddress(ip), ip).toBe(true);
    }
    for (const ip of ['::ffff:8.8.8.8', '::ffff:808:808', '2606:4700::ffff:a00:5']) {
      expect(isInternalAddress(ip), ip).toBe(false);
    }
  });
});

describe('assertModelHostAllowed', () => {
  it('내부 IP 리터럴·localhost 는 막는다', () => {
    for (const u of ['http://169.254.169.254/latest', 'https://127.0.0.1:8443/v1', 'http://[::1]:11434/v1', 'http://localhost:11434/v1', 'http://10.0.0.5/v1']) {
      expect(() => assertModelHostAllowed(new URL(u)), u).toThrow(BlockedModelHostError);
    }
  });

  it('공인 IP·이름은 여기서 통과(이름은 접속 직전 lookup 가드가 본다)', () => {
    expect(() => assertModelHostAllowed(new URL('https://8.8.8.8/v1'))).not.toThrow();
    expect(() => assertModelHostAllowed(new URL('https://api.openai.com/v1'))).not.toThrow();
  });

  it('운영자 허용 목록(MODEL_URL_ALLOWED_HOSTS)에 있는 호스트는 내부 주소여도 통과', () => {
    process.env.MODEL_URL_ALLOWED_HOSTS = ' 10.0.0.5 , LLM.corp.local ';
    expect(() => assertModelHostAllowed(new URL('http://10.0.0.5/v1'))).not.toThrow();
    expect(() => assertModelHostAllowed(new URL('http://10.0.0.6/v1'))).toThrow(BlockedModelHostError);
  });

  it('IPv4 매핑 IPv6 리터럴은 URL 이 16진으로 바꿔도 막고, 공인 매핑은 통과', () => {
    for (const u of ['http://[::ffff:169.254.169.254]/', 'http://[::ffff:10.0.0.5]/v1', 'http://[::ffff:127.0.0.1]:11434/v1']) {
      expect(() => assertModelHostAllowed(new URL(u)), u).toThrow(BlockedModelHostError);
    }
    expect(() => assertModelHostAllowed(new URL('https://[::ffff:8.8.8.8]/v1'))).not.toThrow();
  });

  it('허용 목록의 IPv6 은 URL 과 같은 표기로 맞춰 비교한다(점 표기 매핑·대괄호·줄이지 않은 표기)', () => {
    for (const entry of ['::ffff:10.0.0.5', '[::ffff:10.0.0.5]', '0:0:0:0:0:FFFF:a00:5']) {
      process.env.MODEL_URL_ALLOWED_HOSTS = entry;
      expect(() => assertModelHostAllowed(new URL('http://[::ffff:10.0.0.5]/v1')), entry).not.toThrow();
      expect(() => assertModelHostAllowed(new URL('http://[::ffff:10.0.0.6]/v1')), entry).toThrow(BlockedModelHostError);
    }
  });

  it('허용 목록의 IPv4 는 그 매핑 표기까지 허용하지 않는다', () => {
    process.env.MODEL_URL_ALLOWED_HOSTS = '10.0.0.5';
    expect(() => assertModelHostAllowed(new URL('http://[::ffff:10.0.0.5]/v1'))).toThrow(BlockedModelHostError);
  });
});

describe('guardedLookup', () => {
  it('내부 주소로 풀리는 이름(localhost)은 접속 전에 막는다', async () => {
    await expect(guardedLookup('localhost', {})).rejects.toBeInstanceOf(BlockedModelHostError);
  });

  it('허용 목록의 이름은 내부 주소로 풀려도 통과', async () => {
    process.env.MODEL_URL_ALLOWED_HOSTS = 'localhost';
    const [entries] = await guardedLookup('localhost', {});
    expect(entries.length).toBeGreaterThan(0);
  });
});
