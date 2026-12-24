import dns from 'node:dns';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';

/**
 * 테스트에서 바깥 이름의 실제 DNS 조회를 막는다 — vitest setupFiles 로 테스트 프로세스에서만 건다(운영 코드는 그대로).
 *
 * 왜(WP-3486): 테스트가 쓰는 가짜 주소(api.example.com 등)를 SSRF 가드가 실제로 조회해, CI 에서 조회가 느리면 5초 시간 초과로
 * 가끔 실패했다. localhost·IP 리터럴은 원래 함수로 넘기고, 그 밖의 이름은 네트워크 없이 바로 ENOTFOUND 로 끝낸다.
 *
 * 막는 것은 lookup 뿐이다 — resolve*·Resolver 는 쓰는 코드가 없어 두었다. 쓰게 되면 여기에 더한다.
 *
 * 특정 주소로 풀려야 하는 테스트는 `vi.spyOn(dns.promises, 'lookup')` 으로 결과를 지어낸다
 * (`import { lookup } from …` 처럼 이름으로 가져온 코드에는 닿지 않는다 — `dns.promises.lookup(…)` 처럼 객체로 부르는 코드에만).
 */

/** 조회해도 네트워크로 나가지 않는 이름인가 — localhost(대소문자·끝 점 무시) 또는 IP 리터럴. */
export function isLocalName(hostname: string): boolean {
  // 끝 점을 떼고 보는 것은 localhost 만 — '8.8.8.8.' 은 Node 가 IP 로 보지 않아 실제 조회로 나간다.
  return hostname.toLowerCase().replace(/\.$/, '') === 'localhost' || net.isIP(hostname) !== 0;
}

/** 막아야 하는 조회 대상인가 — 문자열이 아닌 인자는 원래 함수가 검증하게 둔다. */
function isBlocked(hostname: unknown): hostname is string {
  return typeof hostname === 'string' && !isLocalName(hostname);
}

/** 실제 조회 실패와 같은 모양(code·syscall·hostname)의 오류 — 운영 코드의 오류 처리가 그대로 동작한다. */
function notFound(hostname: string): NodeJS.ErrnoException {
  return Object.assign(
    new Error(
      `getaddrinfo ENOTFOUND ${hostname} (noRealDns: 테스트에서는 실제 DNS 를 조회하지 않는다)`,
    ),
    { code: 'ENOTFOUND', syscall: 'getaddrinfo', hostname },
  );
}

const originalLookup = dns.lookup;
dns.lookup = function lookupWithoutRealDns(this: unknown, ...args: unknown[]) {
  const [hostname] = args;
  const callback = args[args.length - 1];
  if (isBlocked(hostname) && typeof callback === 'function') {
    // 실제 lookup 처럼 콜백은 다음 틱에 부른다.
    process.nextTick(callback as (err: NodeJS.ErrnoException) => void, notFound(hostname));
    return;
  }
  return (originalLookup as (...a: unknown[]) => void).apply(this, args);
} as typeof dns.lookup;

const originalPromisesLookup = dns.promises.lookup;
dns.promises.lookup = function promisesLookupWithoutRealDns(this: unknown, ...args: unknown[]) {
  const [hostname] = args;
  if (isBlocked(hostname)) return Promise.reject(notFound(hostname));
  return (originalPromisesLookup as (...a: unknown[]) => Promise<unknown>).apply(this, args);
} as typeof dns.promises.lookup;

// `import { lookup } from 'node:dns'` 같은 이름 있는 import 는 이 호출이 없으면 바꿔 끼우기 전의 원래 함수를 그대로 쓴다.
// (`node:dns/promises` 는 이 파일보다 먼저 불려 있었을 때 같은 일이 생긴다 — 불린 순서에 기대지 않게 함께 맞춘다.)
syncBuiltinESMExports();
