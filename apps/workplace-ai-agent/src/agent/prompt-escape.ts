// 프롬프트에 자료를 태그로 감싸 넣을 때 쓰는 공용 이스케이프 — 자료 안의 닫는 태그로 경계를 닫고 지시문을 끼워 넣는 프롬프트 주입을 막는다.

/**
 * text 안의 닫는 태그(`</태그`, 대소문자 무관)를 `<\/태그` 로 바꾼다 — 읽는 뜻은 그대로 두고 경계만 닫지 못하게 한다.
 *
 * @param tags 막을 태그 이름(정규식 특수문자가 없는 영문 이름)
 */
export function escapeClosingTags(text: string, tags: readonly string[]): string {
  return text.replace(new RegExp(`</(${tags.join('|')})`, 'gi'), '<\\/$1');
}
