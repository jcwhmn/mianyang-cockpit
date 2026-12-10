package com.mianyang.cockpit.api

import com.mianyang.cockpit.persistence.LabelRepository
import com.mianyang.cockpit.persistence.LabelRow
import java.time.Instant
import org.springframework.http.HttpStatus
import org.springframework.web.bind.annotation.DeleteMapping
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.PutMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RestController
import org.springframework.web.server.ResponseStatusException

/** W5:label CRUD(改名按 id 级联)+ record / 整轮挂摘(需求文档 §L1)。 */
@RestController
class LabelController(private val labels: LabelRepository) {
    @GetMapping("/api/labels")
    fun list(): List<LabelRow> = labels.list()

    @PostMapping("/api/labels")
    fun create(@RequestBody req: LabelName): LabelRow {
        val name = nameOf(req)
        if (labels.findByName(name) != null) {
            throw ResponseStatusException(HttpStatus.CONFLICT, "label exists: $name")
        }
        return labels.find(labels.create(name, Instant.now().toString()))!!
    }

    @PutMapping("/api/labels/{id}")
    fun rename(@PathVariable id: Long, @RequestBody req: LabelName): LabelRow {
        val name = nameOf(req)
        val existing = labels.findByName(name)
        if (existing != null && existing.id != id) {
            throw ResponseStatusException(HttpStatus.CONFLICT, "label exists: $name")
        }
        if (!labels.rename(id, name)) throw ResponseStatusException(HttpStatus.NOT_FOUND, "no such label")
        return labels.find(id)!!
    }

    @DeleteMapping("/api/labels/{id}")
    fun delete(@PathVariable id: Long) {
        if (!labels.delete(id)) throw ResponseStatusException(HttpStatus.NOT_FOUND, "no such label")
    }

    @PutMapping("/api/records/{recordId}/labels/{labelId}")
    fun attach(@PathVariable recordId: Long, @PathVariable labelId: Long) {
        requireLabel(labelId)
        if (!labels.recordExists(recordId)) throw ResponseStatusException(HttpStatus.NOT_FOUND, "no such record")
        labels.attachRecord(recordId, labelId)
    }

    @DeleteMapping("/api/records/{recordId}/labels/{labelId}")
    fun detach(@PathVariable recordId: Long, @PathVariable labelId: Long) {
        if (!labels.detachRecord(recordId, labelId)) {
            throw ResponseStatusException(HttpStatus.NOT_FOUND, "no such record-label")
        }
    }

    /** 「标整轮」:一次展开到 turn 内全部 record(tool/detail 也算)。 */
    @PostMapping("/api/sessions/{sessionHash}/turns/{turnKey}/labels/{labelId}")
    fun attachTurn(
        @PathVariable sessionHash: String,
        @PathVariable turnKey: String,
        @PathVariable labelId: Long,
    ): LabelApplyResult {
        requireLabel(labelId)
        return LabelApplyResult(labels.attachTurn(sessionHash, turnKey, labelId))
    }

    private fun requireLabel(id: Long) {
        if (labels.find(id) == null) throw ResponseStatusException(HttpStatus.NOT_FOUND, "no such label")
    }

    private fun nameOf(req: LabelName): String =
        req.name.trim().ifEmpty { throw ResponseStatusException(HttpStatus.BAD_REQUEST, "name required") }
}

data class LabelName(val name: String)

data class LabelApplyResult(val affected: Int)