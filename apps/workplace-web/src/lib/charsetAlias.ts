/** 브라우저(TextDecoder)가 모르는 문자셋 이름(소문자) → 아는 이름. 웹 표준의 euc-kr 은 CP949 확장까지 푼다. 메일 표시 이름과 HTML 파일이 함께 쓴다. */
export const CHARSET_ALIAS: Record<string, string> = {
  cp949: 'euc-kr',
  ms949: 'euc-kr',
  'x-windows-949': 'euc-kr',
  cp932: 'shift_jis',
  cp936: 'gbk',
  cp950: 'big5',
}
