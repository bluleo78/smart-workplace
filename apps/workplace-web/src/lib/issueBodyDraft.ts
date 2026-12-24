// 이슈 본문 편집 로컬 초안(#824) — 저장 안 한 본문을 localStorage 에 두었다가 다시 편집할 때 복구 배너로 안내한다.
// 초안은 쓴 사람의 것이라 키에 사용자·워크스페이스를 넣고, 로그아웃 때 모두 지운다 — 예전엔 키가 프로젝트·이슈뿐이라
// 같은 브라우저로 로그인한 다른 사용자가 앞 사용자의 저장 안 한 글을 [불러오기]로 볼 수 있었다(WP-699).

const PREFIX = 'issue-body-draft:';

/** 초안 주인 — 로그인 사용자 id 와 지금 워크스페이스 id(없으면 null). */
export interface IssueBodyDraftOwner {
  userId: number;
  tenantId: number | null;
}

/** 초안 localStorage 키 — 주인(사용자·워크스페이스) + 프로젝트 + 이슈 번호. */
export function issueBodyDraftKey(owner: IssueBodyDraftOwner, projectKey: string, issueNumber: number): string {
  return `${PREFIX}${owner.userId}:${owner.tenantId ?? '-'}:${projectKey}:${issueNumber}`;
}

// localStorage 접근은 프라이빗 모드·사이트 데이터 차단 환경에서 throw 할 수 있으므로
// 전부 try/catch — 실패해도 편집 자체는 정상 동작해야 한다(#824).
/** 초안 한 건 — 글과, 그 글을 쓰기 시작한 이슈 version·본문(없으면 모름). */
export interface IssueBodyDraftEntry {
  text: string;
  baseVersion?: number;
  /** 편집을 시작한 때의 본문 — 되살릴 때 본문이 실제로 바뀌었는지 가린다(다른 필드만 바뀌어 version 이 오른 경우를 거르려고). */
  baseBody?: string;
}

/** 저장된 값 하나를 초안으로 — 글(text)이 없으면 null. 모르는 타입의 기준 값은 버린다. */
function toEntry(value: unknown): IssueBodyDraftEntry | null {
  const parsed = value as { text?: unknown; baseVersion?: unknown; baseBody?: unknown } | null;
  if (typeof parsed?.text !== 'string') return null;
  const entry: IssueBodyDraftEntry = { text: parsed.text };
  if (typeof parsed.baseVersion === 'number') entry.baseVersion = parsed.baseVersion;
  if (typeof parsed.baseBody === 'string') entry.baseBody = parsed.baseBody;
  return entry;
}

/**
 * 초안 목록 읽기 — 저장한 순서대로, 없으면 빈 목록.
 * 형식: 기준 version 이 있는 초안은 JSON({"v":1,"text","baseVersion"}), 없거나 예전 초안은 평문이다(WP-2095).
 * 왜 기준 version: 되살릴 때 그 사이 본문이 바뀌었는지(=덮어쓰면 남의 글을 잃는지) 판정하는 데 쓴다.
 * 글이 둘 이상이면 첫 글은 그 자리에 두고 나머지를 more 배열에 둔다(WP-3480) — 옛 화면(다른 탭)도 첫 글을 읽는다.
 */
export function readIssueBodyDraftEntries(key: string): IssueBodyDraftEntry[] {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw == null) return [];
    if (raw.startsWith('{"v":1,')) {
      try {
        const parsed = JSON.parse(raw) as { more?: unknown };
        const first = toEntry(parsed);
        if (first) {
          // 망가진 more(배열 아님·글 없는 항목)는 그것만 버린다 — 첫 글까지 잃지 않게.
          const more = Array.isArray(parsed.more) ? parsed.more.map(toEntry).filter((e) => e !== null) : [];
          return [first, ...more];
        }
      } catch {
        // JSON 이 아니면 평문 초안으로 본다.
      }
    }
    return [{ text: raw }];
  } catch {
    return [];
  }
}
/** 첫 초안 — 없으면 null. */
export function readIssueBodyDraftEntry(key: string): IssueBodyDraftEntry | null {
  return readIssueBodyDraftEntries(key)[0] ?? null;
}
/** 첫 초안의 글만 읽는다(기준 version 은 버린다). */
export function readIssueBodyDraft(key: string): string | null {
  return readIssueBodyDraftEntry(key)?.text ?? null;
}
/**
 * 초안 목록 쓰기 — 빈 목록이면 지운다. 하나면 기준 version·본문이 있을 때만 JSON, 없으면 예전처럼 평문(지금까지와 바이트까지 같다).
 * 둘 이상이면 첫 글의 JSON 에 more 를 더한다. 저장 공간이 모자라 실패하면 앞서 저장한 것이 남는다.
 */
export function writeIssueBodyDraftEntries(key: string, entries: IssueBodyDraftEntry[]): void {
  try {
    if (entries.length === 0) {
      window.localStorage.removeItem(key);
      return;
    }
    const [{ text, baseVersion, baseBody }, ...more] = entries;
    const plain = more.length === 0 && baseVersion === undefined && baseBody === undefined;
    const stored = plain
      ? text
      : JSON.stringify({ v: 1, text, baseVersion, baseBody, more: more.length > 0 ? more : undefined });
    window.localStorage.setItem(key, stored);
  } catch {
    // 무시 — 초안 저장은 보완책일 뿐 필수 기능이 아니다.
  }
}
export function clearIssueBodyDraft(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // 무시.
  }
}

// 전체 삭제를 한 횟수 — 지우기 전에 예약한 쓰기가 지운 뒤에 초안을 되살리지 않게 가린다(WP-3455).
let clearGeneration = 0;

/** 쓰기를 예약할 때 읽어 두고, 쓸 때 값이 바뀌었으면 버린다. */
export function getIssueBodyDraftGeneration(): number {
  return clearGeneration;
}

/** 로그아웃 정리 — 이 기기의 본문 초안을 모두 지운다(주인 없는 예전 형식 키 포함). 다른 저장값은 건드리지 않는다. */
export function clearIssueBodyDrafts(): void {
  clearGeneration += 1;
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k?.startsWith(PREFIX)) keys.push(k);
    }
    keys.forEach((k) => window.localStorage.removeItem(k));
  } catch {
    // 무시.
  }
}
