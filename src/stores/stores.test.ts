import { beforeEach, describe, expect, it } from "vitest";
import { useTESStore } from "@/stores/tes";
import { useWESStore } from "@/stores/wes";
import type { TESServer } from "@/types/tasks";
import type { WESServer } from "@/types/workflows";

const url = "https://a.example.org/ga4gh/tes/v1";

describe.each([
    ["TES", useTESStore],
    ["WES", useWESStore],
] as const)("the %s store", (_, store) => {
    /**
     * Load a list with the selected service in the given state
     * @param browserAccess Result of the browser check of the service
     * @returns The selection afterwards
     */
    const reload = (browserAccess?: "ok" | "unavailable" | "refused") => {
        const server = { url, browserAccess } as TESServer & WESServer;
        store.getState().setServers([server]);
        return store.getState().selectedServer;
    };

    beforeEach(() => {
        store.getState().setServers([]);
        store.getState().setSelectedServer(url);
    });

    it("deselects a service that refuses the browser", () => {
        expect(reload("refused")).toBeNull();
    });

    it.each([
        "ok",
        "unavailable",
        undefined,
    ] as const)("keeps a service that is %s selected", (access) => {
        // one that fails for now may come back, e.g. at the next check
        expect(reload(access)).toBe(url);
    });
});
