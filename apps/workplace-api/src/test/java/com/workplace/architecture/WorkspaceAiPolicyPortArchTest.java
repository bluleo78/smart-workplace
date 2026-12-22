package com.workplace.architecture;

import static com.tngtech.archunit.lang.syntax.ArchRuleDefinition.noClasses;

import com.tngtech.archunit.base.DescribedPredicate;
import com.tngtech.archunit.core.importer.ImportOption;
import com.tngtech.archunit.junit.AnalyzeClasses;
import com.tngtech.archunit.junit.ArchTest;
import com.tngtech.archunit.lang.ArchRule;

/**
 * user 가 워크스페이스 AI 정책을 읽을 때는 좁은 읽기 포트 {@code WorkspaceAiPolicyPort} 를 쓴다(WP-3175 리뷰). auth 의 {@code
 * WorkspaceAiSettingService} 는 user 저장소를 쓰므로 user 서비스가 이를 직접 부르면 두 서비스가 서로 의존하게 된다 — 그 상호 의존이 다시
 * 생기지 않게 막는다(user 가 auth 를 전혀 import 하지 못한다는 규칙은 아니다). 클래스 이름이 바뀌어도 조용히 통과하지 않도록 이름 접두사로 막는다.
 */
@AnalyzeClasses(packages = "com.workplace", importOptions = ImportOption.DoNotIncludeTests.class)
public class WorkspaceAiPolicyPortArchTest {

  @ArchTest
  static final ArchRule user_는_auth_의_WorkspaceAiSetting_클래스에_의존하지_않는다 =
      noClasses()
          .that()
          .resideInAPackage("com.workplace.user..")
          .should()
          .dependOnClassesThat(
              DescribedPredicate.describe(
                  "com.workplace.auth 의 WorkspaceAiSetting* 클래스",
                  c ->
                      c.getPackageName().startsWith("com.workplace.auth")
                          && c.getSimpleName().startsWith("WorkspaceAiSetting")));
}
