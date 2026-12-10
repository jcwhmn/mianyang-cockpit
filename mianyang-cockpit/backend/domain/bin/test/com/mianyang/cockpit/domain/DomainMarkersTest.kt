package com.mianyang.cockpit.domain

import kotlin.test.Test
import kotlin.test.assertEquals

class DomainMarkersTest {
    @Test
    fun moduleMarker() {
        assertEquals("domain", DomainMarkers.MODULE)
    }
}
