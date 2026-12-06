import { beforeEach, describe, expect, it, vi } from "vitest";
import { http, httpError, registryUrl, setUp } from "@/test/routes";

const trsUrl = "https://trs.example.org/ga4gh/trs/v2";
const versionUrl = `${trsUrl}/tools/demo/versions/1.0.0`;
const trsService = {
    id: "trs",
    url: `${trsUrl}/`,
    type: { group: "org.ga4gh", artifact: "trs", version: "2.0.1" },
};

/**
 * Mock the registry and a TRS API and load the route
 * @param services Services in the registry, or an error to throw
 */
async function load(services: unknown = [trsService]) {
    const get = vi.spyOn(await http(), "get");
    get.mockImplementation(async (url) => {
        const replies: Record<string, unknown> = {
            [versionUrl]: { descriptor_type: ["WDL"] },
            [`${versionUrl}/WDL/files`]: [
                { file_type: "PRIMARY_DESCRIPTOR", path: "demo.wdl" },
            ],
            [`${versionUrl}/WDL/descriptor`]: { content: "" },
        };
        if (url === `${registryUrl}/services`) {
            if (services instanceof Error) throw services;
            return { status: 200, data: services };
        }
        if (url in replies) return { status: 200, data: replies[url] };
        throw httpError(404);
    });
    const { GET } = await import("./route");
    return { GET, get };
}

const request = (params: Record<string, string>) =>
    new Request(
        `https://app.example.org/api/workflows/trs-tool-version?${new URLSearchParams(params)}`,
    );

beforeEach(() => {
    setUp();
});

describe("GET /api/workflows/trs-tool-version", () => {
    it("loads a tool version of a registered tool registry", async () => {
        const { GET } = await load();
        const response = await GET(
            request({ trs: trsUrl, tool: "demo", version: "1.0.0" }),
        );
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        await expect(response.json()).resolves.toEqual({
            descriptorType: "WDL",
            schema: null,
            trsToolVersion: {
                trsUrl,
                toolId: "demo",
                versionId: "1.0.0",
                primaryDescriptorPath: "demo.wdl",
                descriptorTypeVersions: [],
            },
        });
    });

    it("leaves out the schema with schema=0", async () => {
        const { GET, get } = await load();
        const response = await GET(
            request({
                trs: trsUrl,
                tool: "demo",
                version: "1.0.0",
                schema: "0",
            }),
        );
        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toMatchObject({ schema: null });
        expect(get.mock.calls.map(([url]) => url)).not.toContain(
            `${versionUrl}/WDL/descriptor/ga4gh-io.schema.json`,
        );
    });

    it("passes the type on", async () => {
        const { GET } = await load();
        const response = await GET(
            request({
                trs: trsUrl,
                tool: "demo",
                version: "1.0.0",
                type: "CWL",
            }),
        );
        expect(response.status).toBe(422);
        await expect(response.json()).resolves.toEqual({
            error: "The tool version has no CWL workflow.",
        });
    });

    it.each([
        ["no tool registry", { tool: "demo", version: "1.0.0" }],
        ["no tool", { trs: trsUrl, version: "1.0.0" }],
        ["no version", { trs: trsUrl, tool: "demo" }],
    ])("refuses requests with %s", async (_, params) => {
        const { GET, get } = await load();
        const response = await GET(request(params));
        expect(response.status).toBe(400);
        expect(get).not.toHaveBeenCalled();
    });

    it.each([
        ["isn't in the registry", "https://other.example.org/ga4gh/trs/v2"],
        ["isn't HTTPS", "http://trs.example.org/ga4gh/trs/v2"],
    ])("refuses a tool registry that %s", async (_, trs) => {
        const { GET, get } = await load([
            trsService,
            // a TRS URL under another type doesn't count
            {
                ...trsService,
                url: "https://other.example.org/ga4gh/trs/v2",
                type: { artifact: "wes" },
            },
            null,
        ]);
        const response = await GET(
            request({ trs, tool: "demo", version: "1.0.0" }),
        );
        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toEqual({
            error: "The tool registry isn't in the service registry.",
        });
        expect(get).toHaveBeenCalledTimes(1);
    });

    it("answers 502 when the service registry fails", async () => {
        const { GET } = await load(new Error("down"));
        const response = await GET(
            request({ trs: trsUrl, tool: "demo", version: "1.0.0" }),
        );
        expect(response.status).toBe(502);
        await expect(response.json()).resolves.toEqual({
            error: "Unable to fetch the service registry.",
        });
    });

    it("rethrows unexpected errors", async () => {
        vi.doMock("@/lib/trs", async (original) => ({
            ...(await original<typeof import("@/lib/trs")>()),
            loadTrsToolVersion: async () => {
                throw new TypeError("bug");
            },
        }));
        try {
            const { GET } = await load();
            await expect(
                GET(request({ trs: trsUrl, tool: "demo", version: "1.0.0" })),
            ).rejects.toThrow("bug");
        } finally {
            vi.doUnmock("@/lib/trs");
        }
    });
});
