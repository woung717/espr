package expo.modules.devicesession

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LinkLifecycleTest {
    @Test
    fun deadlineExpiresAtBoundaryAndExtends() {
        var deadline = LinkDeadline(now = 10, timeout = 5)
        assertFalse(deadline.expired(14))
        assertTrue(deadline.expired(15))
        deadline = LinkDeadline(now = 20, timeout = 60)
        assertFalse(deadline.expired(79))
        assertTrue(deadline.expired(80))
    }

    @Test
    fun negativeTimeoutsExpireImmediately() {
        val deadline = LinkDeadline(now = 42, timeout = -10)
        assertTrue(deadline.expired(42))
    }

    @Test
    fun tokenCheckRejectsStaleAndEmptyTokens() {
        assertTrue(LinkTokenCheck.isCurrent("a", "a"))
        assertFalse(LinkTokenCheck.isCurrent("a", "b"))
        assertFalse(LinkTokenCheck.isCurrent("", "a"))
    }

    @Test
    fun mtuRunsOnceAndSubscribesWhenReady() {
        val opening = LinkOpeningSequence()
        assertTrue(opening.beginMtu())
        assertFalse(opening.beginMtu())
        assertTrue(opening.settleMtu())
        assertFalse(opening.settleMtu())
        assertEquals(OpeningStep.Subscribe, opening.afterMtu())
        assertEquals(OpeningStep.Complete, opening.settleSubscription())
        assertFalse(opening.beginMtu())
    }

    @Test
    fun subscriptionBeforeMtuWaitsForMtuThenCompletes() {
        val opening = LinkOpeningSequence()
        assertEquals(OpeningStep.AwaitMtu, opening.settleSubscription())
        assertTrue(opening.beginMtu())
        assertTrue(opening.settleMtu())
        assertEquals(OpeningStep.Complete, opening.afterMtu())
    }
}
