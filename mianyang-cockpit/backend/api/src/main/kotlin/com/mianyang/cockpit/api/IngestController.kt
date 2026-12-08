package com.mianyang.cockpit.api

import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RestController

@RestController
class IngestController(private val ingest: IngestService) {
    /** 手动触发一轮摄取(调试用;定时任务每 5s 自己跑)。 */
    @PostMapping("/api/ingest/run")
    fun run(): IngestService.Report = ingest.run()
}