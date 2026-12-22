// 캘린더 첫 화면 주소(/calendar, 끝 슬래시 허용) 판정(WP-3215).
// 청크 미리 받기 표(routePreloads)와 첫 진입 데이터 미리 요청(initialCalendarPrefetch·AuthContext)이 같은 주소를 대상으로 하게 한 곳에 둔다.
// 라우트가 /calendar 하나뿐이라 깊은 주소(/calendar/week 등)는 NotFound 로 가므로 정확히 일치할 때만 맞는다.
export const CALENDAR_ROOT_PATH = /^\/calendar\/?$/
