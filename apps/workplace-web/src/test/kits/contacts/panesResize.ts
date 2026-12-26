import { stubElementResize } from '../elementResize'

/** 연락처의 목록·상세를 감싼 요소(contact-panes) 폭을 테스트가 정하게 한다(WP-3661) — 쓰는 법은 stubElementResize. */
export const stubPanesResize = () => stubElementResize('contact-panes')
