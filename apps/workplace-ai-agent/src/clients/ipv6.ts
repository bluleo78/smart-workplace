// IPv6 문자열 풀기 — 모델 서버 주소 가드(model-url-guard)와 WebFetch 가드(web-fetch-guard)가 함께 쓴다(WP-3492).
// 같은 주소가 점 표기·16진·축약·대문자로 올 수 있어 글자 모양이 아니라 16비트 묶음 8개로 풀어 판정한다.
// 어느 대역을 막을지는 가드마다 다르므로 여기에 두지 않는다.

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
export function v4From(hi: number, lo: number): string {
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}

/** IPv4 매핑(::ffff:x:y) 묶음이면 안의 IPv4 점 표기, 아니면 null. */
export function mappedIpv4(groups: number[]): string | null {
  const isMapped = groups.slice(0, 5).every((x) => x === 0) && groups[5] === 0xffff;
  return isMapped ? v4From(groups[6]!, groups[7]!) : null;
}
