/** 이슈를 만들 프로젝트가 없어 「이슈 생성」이 꺼진 까닭 — 노트·메일의 이슈 만들기 창이 같은 문구를 쓴다(WP-3438). */
export function NoProjectNotice() {
  return (
    <p className="text-xs text-muted-foreground" data-testid="issue-draft-no-project">
      이슈를 만들 프로젝트가 없습니다
    </p>
  )
}
