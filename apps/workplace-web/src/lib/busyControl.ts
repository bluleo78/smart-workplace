// 처리 중(aria-busy)·잠긴(aria-disabled) 단추·스위치·칸의 옅은 모양(WP-3328, 같은 방식 WP-3291).
// 요소에 opacity 를 걸면 초점 링까지 흐려져 초점 자리가 보이지 않으므로 글자·테두리·바탕 색만 옅게 하고 호버 색도 멈춘다.
// Tailwind 가 소스에서 클래스를 찾으므로 문자열을 조립하지 않고 그대로 적는다. 커서 모양은 쓰는 자리가 정한다.

/** default(채움) 단추. */
export const BUSY_PRIMARY_CLASS = 'bg-primary/50 hover:bg-primary/50'

/** outline 단추 — 자기 색이 있는 자식(muted 숫자, AiLabel 의 AI 색)도 함께 옅게 한다. */
export const BUSY_OUTLINE_CLASS =
  'border-border/50 bg-background text-foreground/50 hover:bg-background hover:text-foreground/50 dark:border-input/50 dark:hover:bg-input/30 [&_.text-muted-foreground]:text-muted-foreground/50 [&_.text-ai-accent]:text-ai-accent/50'

/** 빨간 link 단추 — 바탕·테두리 없이 글자만. */
export const BUSY_DESTRUCTIVE_LINK_CLASS = 'text-destructive/50 hover:text-destructive/50'

/** 스위치 — 다크는 손잡이가 밝아 손잡이도 옅게 한다. */
export const BUSY_SWITCH_CLASS =
  'data-[state=checked]:bg-primary/50 data-[state=unchecked]:bg-input/50 data-[state=unchecked]:border-switch-off-border/50 dark:data-[state=unchecked]:bg-input/40 dark:*:opacity-50'

/**
 * 잠긴 입력·선택 칸(WP-3291). disabled 로 끄면 쓰던 칸의 초점이 body 로 빠지므로 readOnly·aria-disabled 로 알리고,
 * 값 변경·제출은 처리 함수에서 무시한다. 커서까지 여기서 정한다.
 * 값을 고르지 않은 선택 칸은 SelectTrigger 가 data-[placeholder] 로 글자색을 정하므로 그것도 옅게 한다(WP-3386).
 */
export const LOCKED_FIELD_CLASS =
  'cursor-progress border-input/50 text-foreground/50 placeholder:text-muted-foreground/50 data-[placeholder]:text-muted-foreground/50 dark:hover:bg-input/30'
