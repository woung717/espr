import Foundation
import DeviceSessionCore

var failures = 0

func check(_ condition: @autoclosure () -> Bool, _ message: String) {
    if !condition() {
        failures += 1
        print("FAIL: \(message)")
    }
}

var deadline = LinkDeadline(now: 10, timeout: 5)
check(!deadline.expired(at: 14.999), "deadline expires before its boundary")
check(deadline.expired(at: 15), "deadline expires at its boundary")
deadline.extend(now: 20, timeout: 60)
check(!deadline.expired(at: 79.999), "extended deadline expires too early")
check(deadline.expired(at: 80), "extended deadline does not expire")

check(LinkDeadline(now: 42, timeout: -10).expired(at: 42), "negative timeout must expire now")

check(LinkTokenCheck.isCurrent("a", requestedToken: "a"), "matching token rejected")
check(!LinkTokenCheck.isCurrent("a", requestedToken: "b"), "stale token accepted")
check(!LinkTokenCheck.isCurrent("", requestedToken: "a"), "empty token accepted")

check(
    LinkOpeningPolicy.actionAfterNotifications(
        requiresBond: true,
        probe: [1],
        hasWriteCharacteristic: true
    ) == .writeProbe,
    "protected link must send its probe"
)
for (requiresBond, probe, hasWrite) in [
    (false, [UInt8(1)], true),
    (true, [UInt8](), true),
    (true, [UInt8(1)], false),
] {
    check(
        LinkOpeningPolicy.actionAfterNotifications(
            requiresBond: requiresBond,
            probe: probe,
            hasWriteCharacteristic: hasWrite
        ) == .finish,
        "probe policy must finish without bond, probe, or write characteristic"
    )
}

if failures > 0 {
    print("\(failures) check(s) failed")
    exit(1)
}
print("DeviceSessionCore checks passed")
