// AI 위임 작업 목록 주소(/me/ai-tasks) 판정(WP-3218) — 첫 진입 시 화면 청크(routePreloads.ts)와 목록·건수 데이터(useInitialAiTasksPrefetch)를
// 같은 주소에 대해 미리 받도록 한 곳에 둔다. 깊은 주소(/me/ai-tasks/x)·/me 는 일부러 일치하지 않게 좁혀 둔다.
export const AI_TASKS_PATH = /^\/me\/ai-tasks\/?$/
