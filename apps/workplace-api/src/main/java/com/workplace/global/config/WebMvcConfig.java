package com.workplace.global.config;

import com.workplace.global.security.PermissionInterceptor;
import com.workplace.global.security.WebSessionGuard;
import lombok.RequiredArgsConstructor;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Import;
import org.springframework.lang.NonNull;
import org.springframework.web.servlet.config.annotation.AsyncSupportConfigurer;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

@Configuration
// WP-3543: @WebMvcTest 는 일반 @Component 를 띄우지 않는다 — PermissionInterceptor 가 쓰는 가드를 함께 데려온다.
@Import(WebSessionGuard.class)
@RequiredArgsConstructor
public class WebMvcConfig implements WebMvcConfigurer {

  private final PermissionInterceptor permissionInterceptor;

  @Override
  public void addInterceptors(@NonNull InterceptorRegistry registry) {
    registry.addInterceptor(permissionInterceptor).addPathPatterns("/api/v1/**");
  }

  @Override
  public void configureAsyncSupport(@NonNull AsyncSupportConfigurer configurer) {
    configurer.setDefaultTimeout(300_000L);
  }
}
