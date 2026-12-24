// IPv6 문자열 풀기 — 모델 서버 주소 가드(model-url-guard)와 WebFetch 가드(web-fetch-guard)가 함께 쓴다(WP-3492).
// 같은 주소가 점 표기·16진·축약·대문자로 올 수 있어 글자 모양이 아니라 16비트 묶음 8개로 풀어 판정한다.
// 막는 IPv6 대역도 여기 한 곳에 둔다 — 두 가드가 어긋나지 않게. IPv4 대역은 가드마다 달라 부르는 쪽이 판정 함수를 넘긴다.

/** IPv6 문자열을 16비트 묶음 8개로 푼다(:: 축약·끝의 점 표기 IPv4 지원). 형식이 틀리거나 zone(%eth0)이 붙었으면 null. */
export function parseV6(ip: string): number[] | null {
  // zone 은 parseInt 가 조용히 버려 묶음이 틀어진다 — 틀린 묶음으로 판정하느니 풀지 못한 것으로 본다.
  if (ip.includes('%')) return null;
  let s = ip.toLowerCase();
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (dotted) {
    const o = dotted[1]!.split('.').map(Number);
    s = s.slice(0, -dotted[1]!.length) + ((o[0]! << 8) | o[1]!).toString(16) + ':' + ((o[2]! << 8) | o[3]!).toString(16);
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 2 ? fill < 1 : fill !== 0) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? fill : 0).fill('0'), ...tail].map((g) => parseInt(g, 16));
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

/** IPv6 의 16비트 두 묶음(hi·lo)을 점 표기 IPv4 로 바꾼다 — 사상·6to4 주소 안의 IPv4 판정용. */
function v4From(hi: number, lo: number): string {
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}

/** IPv4 매핑(::ffff:x:y) 묶음이면 안의 IPv4 점 표기, 아니면 null. */
export function mappedIpv4(groups: number[]): string | null {
  const isMapped = groups.slice(0, 5).every((x) => x === 0) && groups[5] === 0xffff;
  return isMapped ? v4From(groups[6]!, groups[7]!) : null;
}

/**
 * 막는 IPv6 인가. 안의 IPv4 로 판정하는 매핑(::ffff:x)·6to4 는 가드마다 다른 IPv4 판정(isBlockedV4)을 받아 쓴다.
 * 그 밖에는 ::/96(::·::1·IPv4 호환)·SIIT(::ffff:0:x)·NAT64(64:ff9b::/96·로컬용 64:ff9b:1::/48)·Teredo(2001::/32)·fc00::/7·fe80::/10·fec0::/10·ff00::/8 을 막는다.
 * 풀지 못하는 주소는 판정할 수 없으므로 막는다.
 */
export function isBlockedV6(ip: string, isBlockedV4: (v4: string) => boolean): boolean {
  const g = parseV6(ip);
  if (!g) return true;
  const mapped = mappedIpv4(g);
  if (mapped) return isBlockedV4(mapped);
  // ::/96 — :: 와 ::1, IPv4 호환(::a.b.c.d)까지 통째로 막는다(공인 IPv4 를 이 꼴로 쓸 일은 없다).
  if (g.slice(0, 6).every((x) => x === 0)) return true;
  // ::ffff:0:a.b.c.d(SIIT 변환 주소)도 안의 IPv4 를 가리키므로 막는다.
  if (g.slice(0, 4).every((x) => x === 0) && g[4] === 0xffff && g[5] === 0) return true;
  // 64:ff9b::/96 NAT64 — 안의 IPv4 가 사설이어도 게이트웨이를 거쳐 닿을 수 있어 통째로 막는다.
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return true;
  // 64:ff9b:1::/48 로컬용 NAT64(RFC 8215) — 망마다 안의 IPv4 를 싣는 자리가 달라 풀지 않고 통째로 막는다.
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return true;
  // 2002::/16 6to4 — 둘째·셋째 묶음이 안의 IPv4 다(2002:c0a8:0101:: = 192.168.1.1). 그 IPv4 로 판정한다.
  if (g[0] === 0x2002) return isBlockedV4(v4From(g[1]!, g[2]!));
  // 2001::/32 Teredo — 터널 뒤 주소를 가늠할 수 없어 통째로 막는다.
  if (g[0] === 0x2001 && g[1] === 0) return true;
  return (
    (g[0]! & 0xfe00) === 0xfc00 || // fc00::/7
    (g[0]! & 0xffc0) === 0xfe80 || // fe80::/10
    (g[0]! & 0xffc0) === 0xfec0 || // fec0::/10(옛 사이트 로컬)
    (g[0]! & 0xff00) === 0xff00 // ff00::/8
  );
}
