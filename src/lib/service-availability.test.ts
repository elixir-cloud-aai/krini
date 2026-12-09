import { describe, expect, it } from "vitest";
import {
    BROWSER_UNREACHABLE_REASON,
    UNAVAILABLE_REASON,
} from "./service-availability";

describe("BROWSER_UNREACHABLE_REASON", () => {
    it("says why, without naming a service or a gateway", () => {
        // the user and operator guides quote this text
        expect(BROWSER_UNREACHABLE_REASON).toBe(
            "not reachable from the browser",
        );
    });
});

describe("UNAVAILABLE_REASON", () => {
    it("says that the service may come back", () => {
        // the user and operator guides quote this text
        expect(UNAVAILABLE_REASON).toBe("currently unavailable");
    });
});
