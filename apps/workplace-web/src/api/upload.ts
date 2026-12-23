// 파일 하나를 multipart 로 올리는 공용 호출 — 게시판·결재 첨부가 같이 쓴다.
import { client } from './client'
import { MULTIPART } from './users'

/** multipart `file` 한 개 올리기 — 기본 JSON 헤더를 덮어쓴다(boundary 는 axios 가 채운다). */
export function uploadFile<T>(url: string, file: File) {
  const form = new FormData()
  form.append('file', file)
  return client.post<T>(url, form, MULTIPART)
}
