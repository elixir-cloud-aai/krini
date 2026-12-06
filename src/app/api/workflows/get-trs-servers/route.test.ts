import { beforeEach, describe, expect, it, vi } from "vitest";
import { http, registryUrl, setUp } from "@/test/routes";

/**
 * Mock the registry and load the route
 * @param services Services in the registry, or an error to throw
 */
async function load(services: unknown) {
    const get = vi.spyOn(await http(), "get");
    get.mockImplementation(async (url) => {
        expect(url).toBe(`${registryUrl}/services`);
        if (services instanceof Error) throw services;
        return { status: 200, data: services };
    });
    const { GET } = await import("./route");
    return GET;
}

const service = (
    id: string,
    url: unknown,
    artifact = "trs",
    name?: unknown,
) => ({
    id,
    name,
    url,
    type: { group: "org.ga4gh", artifact, version: "2.0.1" },
});

beforeEach(() => {
    setUp();
});

describe("GET /api/workflows/get-trs-servers", () => {
    it("lists the TRS services over allowed URLs", async () => {
        const GET = await load([
            service(
                "trs",
                "https://trs.example.org/ga4gh/trs/v2/",
                "trs",
                "Tools",
            ),
            service("plain", "http://plain.example.org/ga4gh/trs/v2"),
            service("wes", "https://wes.example.org/ga4gh/wes/v1", "wes"),
            service("unnamed", "https://other.example.org/ga4gh/trs/v2"),
            service(
                "gateway",
                "https://gateway.example.org/ga4gh/trs/v2",
                "trs-gateway",
            ),
            { id: "no-type" },
            null,
        ]);
        const response = await GET();
        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toEqual([
            {
                id: "trs",
                name: "Tools",
                url: "https://trs.example.org/ga4gh/trs/v2",
            },
            {
                id: "unnamed",
                name: "",
                url: "https://other.example.org/ga4gh/trs/v2",
            },
            {
                id: "gateway",
                name: "",
                url: "https://gateway.example.org/ga4gh/trs/v2",
            },
        ]);
    });

    it("answers 502 when the registry fails", async () => {
        const GET = await load(new Error("down"));
        const response = await GET();
        expect(response.status).toBe(502);
        await expect(response.json()).resolves.toEqual({
            error: "Unable to fetch the service registry.",
        });
    });
});
