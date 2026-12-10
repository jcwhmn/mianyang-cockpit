package com.mianyang.cockpit.api

import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RestController

@RestController
class HealthController(private val jdbc: JdbcTemplate) {
    /** 存活探针:DB 可查即健康(摄取管线依赖单库,顺带验证唯一写者前提)。 */
    @GetMapping("/api/health")
    fun health(): Map<String, Any> =
        buildMap<String, Any> {
            put("status", "ok")
            put("records", jdbc.queryForObject("SELECT count(*) FROM records", Long::class.java)!!)
        }
}
