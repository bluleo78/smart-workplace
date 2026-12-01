package com.workplace.support;

import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WORKFLOW;
import static com.workplace.jooq.Tables.WORKFLOW_ASSIGNMENT;

import com.workplace.issue.workflow.dto.CreateWorkflowRequest;
import com.workplace.issue.workflow.dto.SaveWorkflowDraftRequest;
import com.workplace.issue.workflow.dto.WorkflowDetail;
import com.workplace.issue.workflow.service.WorkflowDefinitionService;
import java.util.List;
import java.util.Map;
import org.aopalliance.intercept.MethodInterceptor;
import org.jooq.DSLContext;
import org.springframework.aop.framework.Advised;
import org.springframework.aop.support.AopUtils;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.yaml.snakeyaml.Yaml;

/**
 * 시험용 다리(WP-2230): 워크플로우 정의를 YAML 로 만들 때 옛 {@code roles.<키>.members} 를 담당 지정표(workflow_assignment)로
 * 옮겨 둔다.
 *
 * <p>왜: 실행·게시 검증은 이제 YAML 의 username 이 아니라 지정표로 후보를 푼다. 기존 통합 시험이 YAML 에 members 를 적어 정의를 만들던 것을
 * 그대로 두면서 지정표가 같은 뜻으로 채워지게 하는 한 곳의 시험용 장치다(시험마다 심지 않는다). 정의 서비스의 만들기·초안 저장에 끼어들어 그 YAML 의 members 를
 * 해당 역할의 지정으로 통째로 바꾼다 — 서비스 트랜잭션 안(가장 안쪽)에서 돌아, 같은 트랜잭션에서 곧바로 게시하는 시험도 지정을 본다. 초안 저장은 저장 전에 옮겨 응답의
 * 문제 목록이 그 지정을 반영한다(만들기는 id 가 생긴 뒤라 응답에는 반영되지 않는다). HTTP 와 서비스 직접 호출이 같은 길을 지난다. 운영 코드는 이 표를 YAML
 * 에서 만들지 않는다 — 지정 API 는 다른 작업 몫이다.
 */
@TestConfiguration(proxyBeanMethods = false)
public class WorkflowYamlAssignmentSeedConfig {

  /** 정의 서비스 프록시에 지정 옮기기 조언을 가장 안쪽(트랜잭션 안)으로 붙인다. */
  @Bean
  static BeanPostProcessor workflowYamlAssignmentSeedPostProcessor(ObjectProvider<DSLContext> dsl) {
    return new BeanPostProcessor() {
      @Override
      public Object postProcessAfterInitialization(Object bean, String beanName) {
        if (bean instanceof Advised advised
            && AopUtils.getTargetClass(bean) == WorkflowDefinitionService.class) {
          advised.addAdvice(seedAdvice(dsl));
        }
        return bean;
      }
    };
  }

  /** create 는 만든 뒤(id 가 생긴 뒤), saveDraft 는 저장 전에 YAML 의 members 를 지정표로 옮긴다. */
  private static MethodInterceptor seedAdvice(ObjectProvider<DSLContext> dsl) {
    return invocation -> {
      String method = invocation.getMethod().getName();
      Object[] args = invocation.getArguments();
      if ("saveDraft".equals(method)
          && args.length >= 2
          && args[0] instanceof Long id
          && args[1] instanceof SaveWorkflowDraftRequest req) {
        seed(dsl.getObject(), id, req.yaml());
      }
      Object result = invocation.proceed();
      if ("create".equals(method)
          && args.length >= 2
          && args[1] instanceof CreateWorkflowRequest req
          && result instanceof WorkflowDetail detail) {
        seed(dsl.getObject(), detail.id(), req.yaml());
      }
      return result;
    };
  }

  /**
   * YAML 의 역할별 members 를 그 정의의 ROLE 지정으로 바꾼다(YAML 이 깨졌거나 members 가 없으면 건드리지 않는다). 저장소를 직접 불러 정의 행을
   * 만드는 시험이 부르는 길이기도 하다(서비스를 거치지 않아 조언이 못 본다).
   */
  public static void seed(DSLContext dsl, long workflowId, String yamlText) {
    Object root;
    try {
      root = new Yaml().load(yamlText);
    } catch (RuntimeException e) {
      return;
    }
    if (!(root instanceof Map<?, ?> top) || !(top.get("roles") instanceof Map<?, ?> roles)) {
      return;
    }
    Long tenantId =
        dsl.select(WORKFLOW.TENANT_ID)
            .from(WORKFLOW)
            .where(WORKFLOW.ID.eq(workflowId))
            .fetchOne(0, Long.class);
    if (tenantId == null) {
      return;
    }
    for (Map.Entry<?, ?> e : roles.entrySet()) {
      if (!(e.getValue() instanceof Map<?, ?> role)
          || !(role.get("members") instanceof List<?> names)) {
        continue;
      }
      String key = String.valueOf(e.getKey());
      dsl.deleteFrom(WORKFLOW_ASSIGNMENT)
          .where(WORKFLOW_ASSIGNMENT.WORKFLOW_ID.eq(workflowId))
          .and(WORKFLOW_ASSIGNMENT.KIND.eq("ROLE"))
          .and(WORKFLOW_ASSIGNMENT.KEY.eq(key))
          .execute();
      List<String> usernames = names.stream().map(String::valueOf).toList();
      for (Long uid :
          dsl.select(USER.ID).from(USER).where(USER.USERNAME.in(usernames)).fetch(USER.ID)) {
        dsl.insertInto(WORKFLOW_ASSIGNMENT)
            .set(WORKFLOW_ASSIGNMENT.TENANT_ID, tenantId)
            .set(WORKFLOW_ASSIGNMENT.WORKFLOW_ID, workflowId)
            .set(WORKFLOW_ASSIGNMENT.KIND, "ROLE")
            .set(WORKFLOW_ASSIGNMENT.KEY, key)
            .set(WORKFLOW_ASSIGNMENT.USER_ID, uid)
            .onConflictDoNothing()
            .execute();
      }
    }
  }
}
