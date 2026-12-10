package com.mianyang.cockpit.api

import org.springframework.boot.autoconfigure.SpringBootApplication
import org.springframework.boot.runApplication
import org.springframework.scheduling.annotation.EnableScheduling

@SpringBootApplication(scanBasePackages = ["com.mianyang.cockpit"])
@EnableScheduling
class CockpitApplication

fun main(args: Array<String>) {
    runApplication<CockpitApplication>(*args)
}
