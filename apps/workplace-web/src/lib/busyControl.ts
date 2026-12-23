// 처리 중(aria-busy)·잠긴(aria-disabled) 단추·스위치의 옅은 모양(WP-3328, 같은 방식 WP-3291).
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
