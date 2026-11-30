package expo.modules.devicesession

/** A per-link operation deadline measured on the Android monotonic clock. */
data class LinkDeadline(val at: Long) {
    constructor(now: Long, timeout: Long) : this(now + timeout.coerceAtLeast(0))

    fun expired(now: Long): Boolean = now >= at
}

/** Exact-match token guard; stale callbacks must never act on a reconnected link. */
object LinkTokenCheck {
    fun isCurrent(linkToken: String, requestedToken: String): Boolean = linkToken == requestedToken
}

enum class OpeningStep {
    Subscribe,
    AwaitMtu,
    Complete
}

/**
 * MTU and CCCD ordering shared by both supported device families. The PCM must negotiate MTU
 * before subscribing; a descriptor callback that arrives first carries no extra ordering power.
 */
class LinkOpeningSequence {
    var mtuReady: Boolean = false
        private set
    var subscribed: Boolean = false
        private set

    fun beginMtu(): Boolean {
        if (mtuRequested || mtuReady) return false
        mtuRequested = true
        return true
    }

    /** Returns false when the MTU result (or fallback) already arrived. */
    fun settleMtu(): Boolean {
        if (mtuReady) return false
        mtuReady = true
        return true
    }

    fun settleSubscription(): OpeningStep {
        subscribed = true
        return if (mtuReady) OpeningStep.Complete else OpeningStep.AwaitMtu
    }

    fun afterMtu(): OpeningStep = if (subscribed) OpeningStep.Complete else OpeningStep.Subscribe

    private var mtuRequested = false
}
