// 날짜 포맷터 캐시 — shadcn Calendar(components/ui/calendar.tsx)의 DayPicker 라벨·data-day 는 렌더마다 불리는데 toLocale*String 은 매번 새
// Intl.DateTimeFormat 을 만든다(미니 달력 한 번의 렌더에 약 90회 생성 → 첫 열기 long task, WP-2799).
// 로케일·옵션 조합별로 한 번 만든 인스턴스를 재사용해 생성 비용을 없앤다.
const formatterCache = new Map<string, Intl.DateTimeFormat>()

/**
 * 같은 로케일·옵션 조합은 항상 같은 Intl.DateTimeFormat 인스턴스를 돌려준다.
 * 키는 locale 과 JSON.stringify(options) 를 잇는다 — 호출 지점이 리터럴 옵션이므로
 * 내용이 같으면 키도 같고, 로케일·옵션이 다르면 인스턴스가 섞이지 않는다.
 */
export function cachedDateFormatter(
  locale: string,
  options: Intl.DateTimeFormatOptions
): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(options)}`
  const cached = formatterCache.get(key)
  if (cached) return cached
  const formatter = new Intl.DateTimeFormat(locale, options)
  formatterCache.set(key, formatter)
  return formatter
}
