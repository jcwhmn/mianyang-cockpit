package com.mianyang.cockpit.api

import org.springframework.boot.autoconfigure.SpringBootApplication
import org.springframework.boot.runApplication
import org.springframework.scheduling.annotation.EnableScheduling

@SpringBootApplication
@EnableScheduling
class CockpitApplication

fun main(args: Array<String>) {
    runApplication<CockpitApplication>(*args)
}
