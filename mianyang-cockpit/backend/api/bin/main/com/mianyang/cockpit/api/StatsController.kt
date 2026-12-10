package com.mianyang.cockpit.api

import com.mianyang.cockpit.persistence.StatsDay
import com.mianyang.cockpit.persistence.StatsModel
import com.mianyang.cockpit.persistence.StatsRepository
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController

/** W5:日×项目统计 + 模型分布(需求文档 §L2;SQL 口径见设计文档 §4)。 */
@RestController
class StatsController(private val stats: StatsRepository) {
    @GetMapping("/api/stats")
    fun stats(
        @RequestParam(required = false) from: String?,
        @RequestParam(required = false) to: String?,
    ): StatsResponse = StatsResponse(from, to, stats.days(from, to), stats.models(from, to))
}

data class StatsResponse(
    val from: String?,
    val to: String?,
    val days: List<StatsDay>,
    val models: List<StatsModel>,
)