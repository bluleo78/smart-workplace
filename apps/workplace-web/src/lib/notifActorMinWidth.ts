/**
 * 알림 행 둘째 줄의 행위자 이름이 줄어들 때 지킬 최소 폭(em)을 구한다(WP-2586).
 *
 * 이름은 줄이 좁으면 메타보다 먼저 말줄임으로 줄어드는데, 최소 폭이 없으면 메타가 줄을 채울 때 0px 로 사라져
 * 「누가」가 말줄임표도 없이 소멸한다. 그래서 한두 글자와 「…」가 보일 만큼(MAX_EM)은 지킨다.
 * 고정값(3em)을 쓰면 1~2자짜리 짧은 이름에도 빈칸이 생기므로, 이름의 추정 폭과 MAX_EM 중 작은 쪽을 쓴다.
 * 한글·한자·가나 같은 전각 글자는 1em, 그 밖(라틴·숫자·공백)은 0.6em 로 어림한다.
 */
const MAX_EM = 3;
const CJK = /[\u1100-\u11ff\u3040-\u30ff\u3130-\u318f\u3400-\u9fff\uac00-\ud7af\uff00-\uffef]/;

export function actorNameMinWidthEm(name: string): number {
  let em = 0;
  for (const ch of name) {
    em += CJK.test(ch) ? 1 : 0.6;
    if (em >= MAX_EM) return MAX_EM;
  }
  return em;
}
