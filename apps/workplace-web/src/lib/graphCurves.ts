/**
 * 워크플로우 그래프 간선의 곡선 경로 순수 함수.
 * 점 목록(출발·경유·도착)을 부드러운 3차 베지어로 잇고, 곡선이 노드 상자를 지나면
 * 둥근 꺾은선으로 돌아간다. DOM·React 와 무관해 단위 테스트로 검증한다.
 */

export type CurvePoint = { x: number; y: number };
export interface CurveBox { x: number; y: number; width: number; height: number }

/** 세그먼트마다 뽑는 표본 수(끝점은 따로 더한다). */
const SAMPLES_PER_SEGMENT = 16;
/** 둥근 꺾은선 모서리의 최대 반지름. */
const MAX_RADIUS = 12;

const fmt = (p: CurvePoint) => `${p.x},${p.y}`;

/** 3차 베지어 위의 t 지점. */
function cubicAt(p0: CurvePoint, c1: CurvePoint, c2: CurvePoint, p1: CurvePoint, t: number): CurvePoint {
  const u = 1 - t;
  const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
  return { x: a * p0.x + b * c1.x + c * c2.x + d * p1.x, y: a * p0.y + b * c1.y + c * c2.y + d * p1.y };
}

/** 2차 베지어 위의 t 지점. */
function quadAt(p0: CurvePoint, c: CurvePoint, p1: CurvePoint, t: number): CurvePoint {
  const u = 1 - t;
  return { x: u * u * p0.x + 2 * u * t * c.x + t * t * p1.x, y: u * u * p0.y + 2 * u * t * c.y + t * t * p1.y };
}

/**
 * 표본 점이 상자 안쪽(경계에서 1px 들어간 곳)에 있는지.
 * 경계에 스치는 정도는 막힌 것으로 보지 않는다.
 */
export function pathEntersBox(samples: CurvePoint[], box: CurveBox): boolean {
  return samples.some(
    (s) => s.x > box.x + 1 && s.x < box.x + box.width - 1 && s.y > box.y + 1 && s.y < box.y + box.height - 1,
  );
}

/** 점 사이 거리. */
const dist = (a: CurvePoint, b: CurvePoint) => Math.hypot(b.x - a.x, b.y - a.y);

/** 두 점 사이 직선 위로 거리 d 만큼 a 에서 b 쪽으로 간 점. */
function toward(a: CurvePoint, b: CurvePoint, d: number): CurvePoint {
  const len = dist(a, b);
  if (len === 0) return { ...a };
  return { x: a.x + ((b.x - a.x) * d) / len, y: a.y + ((b.y - a.y) * d) / len };
}

/**
 * 점 2개짜리 곡선의 접선 방향. 'auto' 는 세로 변위가 더 크면 세로 접선, 아니면 가로 접선.
 * 'horizontal' 은 늘 가로 접선 — 노드 옆 변끼리 잇는 선(옆 질문 왕복 선)이 아래로 비켜도 카드 테두리를 타지 않게 한다(WP-2184).
 */
export type CurveTangent = 'auto' | 'horizontal';

/** 곡선 경로(3차 베지어)와 그 표본. 점 2개면 접선 규칙, 3개 이상이면 균일 Catmull-Rom. */
function smooth(points: CurvePoint[], tangent: CurveTangent): { d: string; samples: CurvePoint[] } {
  const segs: string[] = [];
  const samples: CurvePoint[] = [];
  const n = points.length;
  for (let i = 0; i < n - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    let c1: CurvePoint;
    let c2: CurvePoint;
    if (n === 2) {
      // 'auto' 에서 세로 변위가 더 크면 세로 접선(가운데 높이), 아니면 가로 접선(가운데 너비). 'horizontal' 은 늘 가로 접선
      if (tangent === 'auto' && Math.abs(p1.y - p0.y) >= Math.abs(p1.x - p0.x)) {
        const my = (p0.y + p1.y) / 2;
        c1 = { x: p0.x, y: my };
        c2 = { x: p1.x, y: my };
      } else {
        const mx = (p0.x + p1.x) / 2;
        c1 = { x: mx, y: p0.y };
        c2 = { x: mx, y: p1.y };
      }
    } else {
      // 양 끝은 끝점을 복제해 접선을 만든다
      const prev = points[Math.max(i - 1, 0)];
      const next = points[Math.min(i + 2, n - 1)];
      c1 = { x: p0.x + (p1.x - prev.x) / 6, y: p0.y + (p1.y - prev.y) / 6 };
      c2 = { x: p1.x - (next.x - p0.x) / 6, y: p1.y - (next.y - p0.y) / 6 };
    }
    segs.push(`C ${fmt(c1)} ${fmt(c2)} ${fmt(p1)}`);
    for (let k = 0; k < SAMPLES_PER_SEGMENT; k++) samples.push(cubicAt(p0, c1, c2, p1, k / SAMPLES_PER_SEGMENT));
  }
  samples.push({ ...points[n - 1] });
  return { d: `M ${fmt(points[0])} ${segs.join(' ')}`, samples };
}

/** 둥근 꺾은선: 꺾임점마다 2차 베지어 모서리. 표본도 같은 식으로 뽑는다. */
function rounded(points: CurvePoint[]): { d: string; samples: CurvePoint[] } {
  const n = points.length;
  const parts: string[] = [`M ${fmt(points[0])}`];
  const samples: CurvePoint[] = [];
  /** 직선 구간 표본 추가(끝점 제외). */
  const line = (a: CurvePoint, b: CurvePoint) => {
    for (let k = 0; k < SAMPLES_PER_SEGMENT; k++) {
      const t = k / SAMPLES_PER_SEGMENT;
      samples.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  };
  let cur = points[0];
  for (let i = 1; i < n - 1; i++) {
    const corner = points[i];
    const r = Math.min(MAX_RADIUS, dist(points[i - 1], corner) / 2, dist(corner, points[i + 1]) / 2);
    const enter = toward(corner, points[i - 1], r);
    const exit = toward(corner, points[i + 1], r);
    parts.push(`L ${fmt(enter)}`, `Q ${fmt(corner)} ${fmt(exit)}`);
    line(cur, enter);
    for (let k = 0; k < SAMPLES_PER_SEGMENT; k++) samples.push(quadAt(enter, corner, exit, k / SAMPLES_PER_SEGMENT));
    cur = exit;
  }
  const last = points[n - 1];
  parts.push(`L ${fmt(last)}`);
  line(cur, last);
  samples.push({ ...last });
  return { d: parts.join(' '), samples };
}

/**
 * 점들을 잇는 곡선 경로. 곡선 표본이 장애물 상자 안쪽에 들어가면 둥근 꺾은선으로 돌아가고
 * curved=false 를 돌려준다. 점이 2개 미만이면 경로 없이(d='') 입력을 그대로 표본으로 돌려준다.
 * tangent 는 점 2개일 때의 접선 방향(기본 'auto', CurveTangent 참고).
 */
export function curvedPath(
  points: CurvePoint[],
  opts?: { obstacles?: CurveBox[]; tangent?: CurveTangent },
): { d: string; samples: CurvePoint[]; curved: boolean } {
  if (points.length < 2) return { d: '', samples: points, curved: true };
  const s = smooth(points, opts?.tangent ?? 'auto');
  const obstacles = opts?.obstacles ?? [];
  if (!obstacles.some((b) => pathEntersBox(s.samples, b))) return { ...s, curved: true };
  return { ...rounded(points), curved: false };
}

/** 키를 가진 노드 상자 — 간선마다 양 끝 노드를 장애물에서 빼려고 키로 가른다. */
export type KeyedCurveBox = CurveBox & { key: string };

/**
 * 간선 하나의 곡선 경로(d). 양 끝 노드(from·to)를 뺀 노드 상자들을 장애물로 curvedPath 를 부른다.
 * 왜: 편집 그래프·읽기 전용 그래프(전체·compact)가 같은 「양 끝 빼고 피하기」 규칙을 각자 되풀이하던 것을 한 곳에 모은다(WP-2184).
 */
export function edgeCurve(
  points: CurvePoint[],
  boxes: readonly KeyedCurveBox[],
  from: string,
  to: string,
  tangent?: CurveTangent,
): string {
  const obstacles = boxes.filter((b) => b.key !== from && b.key !== to);
  return curvedPath(points, { obstacles, tangent }).d;
}

/**
 * 질문 선 스타일(WP-2184) — 가늘고 흐린 점선. 편집 그래프 간선(RoutedEdge)·범례·실행 상세 compact 그래프의 곁 노드 선이 함께 쓴다.
 * 왜 여기 두나: 읽기 전용 그래프(WorkflowGraphView)가 ReactFlow 그림 조각 파일을 불러오지 않고도 같은 값을 쓰게 한다.
 * SVG 속성(stroke·strokeWidth·strokeDasharray)으로 펼치거나 style 객체로 그대로 넘긴다.
 */
export const QUESTION_EDGE_STYLE = { strokeWidth: 1, stroke: 'var(--muted-foreground)', strokeDasharray: '2 3' } as const;
