/**
 * 워크플로우 YAML 편집기(CodeMirror 6) 찾기 창의 한국어 문구 — `EditorState.phrases` 로 넘긴다(WP-2548).
 * 키는 @codemirror/search 가 `state.phrase("…")` 로 부르는 영어 원문 철자 그대로여야 번역된다
 * (node_modules/@codemirror/search/dist/index.js 의 phrase 호출에서 확인). `$` 는 CM 이 숫자로 바꿔 넣는 자리다.
 */
export const workflowYamlSearchPhrases: Record<string, string> = {
  // 찾기 창 입력칸·단추·선택 상자
  'Find': '찾기',
  'Replace': '바꿀 내용',
  'next': '다음',
  'previous': '이전',
  'all': '모두',
  'match case': '대소문자',
  'regexp': '정규식',
  'by word': '단어 단위',
  'replace': '바꾸기',
  'replace all': '모두 바꾸기',
  'close': '닫기',
  // 줄 이동 창(Ctrl+Alt+G)
  'Go to line': '줄 이동',
  'go': '이동',
  // 화면 읽기 프로그램 알림
  'current match': '현재 일치',
  'on line': '줄',
  'replaced match on line $': '$행 1개 바꿈',
  'replaced $ matches': '$개 바꿈',
}
