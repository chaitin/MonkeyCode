package com.chaitin.monkeyai

import com.swmansion.rnscreens.RemovalTransitionQueue
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class RemovalTransitionQueueTest {
    @Test
    fun preparesBeforeChildrenAreRemovedEvenWhenPostedCallbackHasNotRun() {
        val events = mutableListOf<String>()
        val queue = RemovalTransitionQueue<String>()
        queue.enqueue("screen")

        // 模拟 Fabric 的 willMountItems -> 执行卸载批次；不执行消息队列中的 post。
        queue.flush { events.add("prepare:$it") }
        events.add("remove:children")
        queue.flush { events.add("duplicate:$it") }

        assertEquals(listOf("prepare:screen", "remove:children"), events)
    }

    @Test
    fun transfersWorkFromCoordinatorThreadToMountingThread() {
        val queue = RemovalTransitionQueue<Int>()
        val prepared = mutableListOf<Int>()
        val caller = Thread.currentThread()
        val producer = Thread { repeat(100) { queue.enqueue(it) } }
        producer.start()
        producer.join()

        assertTrue(prepared.isEmpty())
        queue.flush {
            assertEquals(caller, Thread.currentThread())
            prepared.add(it)
        }
        assertEquals((0 until 100).toList(), prepared)
    }

    @Test
    fun invalidationDiscardsPendingViews() {
        val queue = RemovalTransitionQueue<String>()
        queue.enqueue("old-surface")
        queue.clear()
        var count = 0
        queue.flush { count++ }
        assertEquals(0, count)

        queue.enqueue("new-surface")
        queue.flush { count++ }
        assertEquals(1, count)
    }
}
