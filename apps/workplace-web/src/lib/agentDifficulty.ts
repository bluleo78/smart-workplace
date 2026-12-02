// AI 가 맡을 수 있는 난이도(WP-2245) — 서버 등급 값(HIGH|MID|LOW)을 화면 글자(상·중·하)로 옮기는 한 곳.

/** 서버가 쓰는 등급 값. */
export type AgentDifficulty = 'HIGH' | 'MID' | 'LOW';
/** 값이 어디서 왔는가 — SET=관리자가 정함 · DEFAULT=도구 기본값. */
export type AgentDifficultySource = 'SET' | 'DEFAULT';

/** 등급 → 화면 글자. */
export const DIFFICULTY_LABEL: Record<AgentDifficulty, string> = { HIGH: '상', MID: '중', LOW: '하' };

/** 고르기 항목 순서(라벨 표의 선언 순서, 기본 항목 DEFAULT 는 따로 맨 위에 둔다). */
export const DIFFICULTY_OPTIONS = Object.keys(DIFFICULTY_LABEL) as AgentDifficulty[];

/** 고르기 안내 문구 — 개발자 할당 단계의 자격 기준을 알린다. */
export const DIFFICULTY_HINT = '개발자 할당 단계가 이슈 난이도 이상을 맡을 수 있는 AI 만 고릅니다';

/** 「기본 — 하 (opencode)」 — 기본 항목 글자. 도구를 모르면 「모름」. */
export function defaultDifficultyLabel(level: AgentDifficulty, tool: string | null | undefined): string {
  return `기본 — ${DIFFICULTY_LABEL[level]} (${tool || '모름'})`;
}
