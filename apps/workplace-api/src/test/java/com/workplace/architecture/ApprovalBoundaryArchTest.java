package com.workplace.architecture;

import static com.tngtech.archunit.lang.syntax.ArchRuleDefinition.classes;

import com.tngtech.archunit.base.DescribedPredicate;
import com.tngtech.archunit.core.domain.JavaClass;
import com.tngtech.archunit.core.importer.ImportOption;
import com.tngtech.archunit.junit.AnalyzeClasses;
import com.tngtech.archunit.junit.ArchTest;
import com.tngtech.archunit.lang.ArchRule;

/**
 * approval 모듈은 다른 도메인 패키지를 직접 import 하지 않는다 — 허용된 것은 자기 패키지({@code approval}), 공통 기반({@code
 * global}), jOOQ 생성 코드({@code jooq})뿐이다. 도메인 간 통신은 이벤트나 global 포트로 하고, 다른 도메인 타입을 끌어오면
 * 막는다(CLAUDE.md 「새 도메인 모듈」 원칙). com.workplace 밖의 타입(JDK·Spring·jOOQ·Jackson 등)은 도메인 의존이 아니므로 허용한다.
 */
@AnalyzeClasses(packages = "com.workplace", importOptions = ImportOption.DoNotIncludeTests.class)
public class ApprovalBoundaryArchTest {

  /** approval 이 의존해도 되는 타입인지: com.workplace 밖이거나, approval·global·jooq 패키지에 속하면 허용. */
  private static boolean allowedForApproval(JavaClass c) {
    String name = c.getPackageName();
    return !inPackage(name, "com.workplace")
        || inPackage(name, "com.workplace.approval")
        || inPackage(name, "com.workplace.global")
        || inPackage(name, "com.workplace.jooq");
  }

  /** 패키지 이름이 base 와 같거나 그 하위인지 — 점 경계를 지켜 approvalx 같은 이웃 이름을 걸러낸다. */
  private static boolean inPackage(String name, String base) {
    return name.equals(base) || name.startsWith(base + ".");
  }

  @ArchTest
  static final ArchRule approval_은_global_밖의_도메인을_쓰지_않는다 =
      classes()
          .that()
          .resideInAPackage("com.workplace.approval..")
          .should()
          .onlyDependOnClassesThat(
              new DescribedPredicate<JavaClass>("approval, global, jooq 이거나 com.workplace 밖의 타입") {
                @Override
                public boolean test(JavaClass c) {
                  return allowedForApproval(c);
                }
              });
}
