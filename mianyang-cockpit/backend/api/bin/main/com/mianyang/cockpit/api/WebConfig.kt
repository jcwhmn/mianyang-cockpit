package com.mianyang.cockpit.api

import org.springframework.context.annotation.Configuration
import org.springframework.web.servlet.config.annotation.CorsRegistry
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer

/** 前端(3100)浏览器直连 API(8090):单机单人,放开本机来源即可。 */
@Configuration
class WebConfig : WebMvcConfigurer {
    override fun addCorsMappings(registry: CorsRegistry) {
        registry.addMapping("/api/**")
            .allowedOrigins("http://localhost:3100", "http://127.0.0.1:3100")
            .allowedMethods("GET", "POST", "PUT", "DELETE", "PATCH")
    }
}
