import { describe, expect, it } from 'vitest';

import { curvedPath, pathEntersBox } from './graphCurves';

describe('curvedPath', () => {
  it('curvedPath_twoVertical_isStraightLine', () => {
    const r = curvedPath([{ x: 0, y: 0 }, { x: 0, y: 100 }]);
    expect(r.d).toBe('M 0,0 C 0,50 0,50 0,100');
    expect(r.curved).toBe(true);
  });

  it('curvedPath_twoDiagonal_verticalTangents', () => {
    expect(curvedPath([{ x: 0, y: 0 }, { x: 60, y: 100 }]).d).toBe('M 0,0 C 0,50 60,50 60,100');
    expect(curvedPath([{ x: 0, y: 0 }, { x: 100, y: 20 }]).d).toBe('M 0,0 C 50,0 50,20 100,20');
  });

  it('curvedPath_horizontalTangent_twoPoints', () => {
    // 세로 변위가 더 커도 'horizontal' 이면 가로 접선(제어점 = 가운데 x 에 두 끝 y)
    expect(curvedPath([{ x: 0, y: 0 }, { x: 40, y: 120 }], { tangent: 'horizontal' }).d).toBe('M 0,0 C 20,0 20,120 40,120');
    // 기본('auto')은 같은 점에서 세로 접선 그대로
    expect(curvedPath([{ x: 0, y: 0 }, { x: 40, y: 120 }]).d).toBe('M 0,0 C 0,60 40,60 40,120');
  });

  it('curvedPath_manyPoints_passesThroughEveryPoint', () => {
    const pts = [{ x: 0, y: 0 }, { x: 40, y: 80 }, { x: 120, y: 90 }, { x: 150, y: 200 }];
    const r = curvedPath(pts);
    for (const p of pts) {
      expect(r.samples.some((s) => Math.abs(s.x - p.x) < 0.01 && Math.abs(s.y - p.y) < 0.01)).toBe(true);
    }
    expect(r.d.match(/M/g)).toHaveLength(1);
    expect(r.d.match(/C/g)).toHaveLength(3);
  });

  it('curvedPath_crossesObstacle_fallsBackToRounded', () => {
    const pts = [{ x: 0, y: 0 }, { x: 0, y: 100 }, { x: 100, y: 100 }];
    const box = { x: -2, y: 98, width: 4, height: 4 };
    const r = curvedPath(pts, { obstacles: [box] });
    expect(r.curved).toBe(false);
    expect(r.d).toContain('Q');
    expect(pathEntersBox(r.samples, box)).toBe(false);
  });

  it('curvedPath_singlePoint_orEmpty', () => {
    expect(curvedPath([])).toEqual({ d: '', samples: [], curved: true });
    const one = [{ x: 3, y: 4 }];
    const r = curvedPath(one);
    expect(r.d).toBe('');
    expect(r.samples).toEqual(one);
  });
});

describe('pathEntersBox', () => {
  it('경계에서 1px 안쪽부터 들어간 것으로 본다', () => {
    const box = { x: 0, y: 0, width: 10, height: 10 };
    expect(pathEntersBox([{ x: 0.5, y: 5 }], box)).toBe(false);
    expect(pathEntersBox([{ x: 5, y: 5 }], box)).toBe(true);
  });
});
