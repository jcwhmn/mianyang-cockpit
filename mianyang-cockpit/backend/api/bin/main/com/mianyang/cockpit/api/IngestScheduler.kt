package com.mianyang.cockpit.api

import org.slf4j.LoggerFactory
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.stereotype.Component

/**
 * 定时摄取(与 IngestService 分开:测试里靠 `mianyang.ingest.scheduled=false` 关掉,避免测试动生产目录)。
 */
@Component
class IngestScheduler(private val ingest: IngestService) {
    private val log = LoggerFactory.getLogger(javaClass)

    @Scheduled(fixedDelayString = "\${mianyang.ingest.interval-ms:5000}")
    fun tick() {
        if (!enabled) return
        runCatching { ingest.run() }.onFailure { log.warn("ingest round failed", it) }
    }

    @org.springframework.beans.factory.annotation.Value("\${mianyang.ingest.scheduled:true}")
    var enabled: Boolean = true
}
