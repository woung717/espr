import Foundation

/// A per-link operation deadline measured on a monotonic clock.
public struct LinkDeadline: Equatable {
    public private(set) var at: TimeInterval

    public init(now: TimeInterval, timeout: TimeInterval) {
        at = now + max(0, timeout)
    }

    public func expired(at now: TimeInterval) -> Bool {
        now >= at
    }

    public mutating func extend(now: TimeInterval, timeout: TimeInterval) {
        at = now + max(0, timeout)
    }
}

/// Exact-match token guard; stale async callbacks must never act on a reconnected link.
public enum LinkTokenCheck {
    public static func isCurrent(_ linkToken: String, requestedToken: String) -> Bool {
        linkToken == requestedToken
    }
}

public enum ProbeAction: Equatable {
    case writeProbe
    case finish
}

/// Protected links write one read-only probe after notifications are ready.
public enum LinkOpeningPolicy {
    public static func actionAfterNotifications(
        requiresBond: Bool,
        probe: [UInt8],
        hasWriteCharacteristic: Bool
    ) -> ProbeAction {
        requiresBond && !probe.isEmpty && hasWriteCharacteristic ? .writeProbe : .finish
    }
}
