package com.mianyang.cockpit.api

import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.data.jdbc.core.dialect.JdbcDialect
import org.springframework.data.jdbc.core.dialect.JdbcPostgresDialect

/** sqlite 无内置方言;SQL 全 ANSI 可移植(ADR-001),借 pg 方言(恰与未来迁移目标一致)。 */
@Configuration
class PersistenceConfig {
    @Bean
    fun jdbcDialect(): JdbcDialect = JdbcPostgresDialect.INSTANCE
}
