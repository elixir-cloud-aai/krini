import { describe, expect, it } from "vitest";
import { BROWSER_UNREACHABLE_REASON } from "./service-availability";

describe("BROWSER_UNREACHABLE_REASON", () => {
    it("says why and points to the gateway, without naming a service", () => {
        // the user guide quotes this text
        expect(BROWSER_UNREACHABLE_REASON).toBe(
            "not reachable from the browser; use the gateway",
        );
    });
});
