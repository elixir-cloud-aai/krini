import { describe, expect, it, vi } from "vitest";
import { loadSchemaRun, SCHEMA_URL_TIMEOUT_MS } from "./schema-run";

const trsUrl = "https://trs.example.org/ga4gh/trs/v2";
const trsSchema = { title: "from TRS" };
const result = (schema: unknown = trsSchema) => ({
    descriptorType: "WDL",
    schema,
    trsToolVersion: {
        trsUrl,
        toolId: "demo",
        versionId: "1.0.0",
        primaryDescriptorPath: "demo.wdl",
        descriptorTypeVersions: ["1.1"],
    },
});
/** Where the schema of `result()` came from */
const provenance = (source: string, extra: Record<string, string> = {}) => ({
    source,
    trsUrl,
    toolId: "demo",
    versionId: "1.0.0",
    descriptorType: "WDL",
    ...extra,
});
const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status });

/**
 * A fetch that answers Krini's route and the schema URL
 * @param route Answer of the route
 * @param schemaUrl Answer of the schema URL (an error: a network error)
 */
function fetcher(route: Response | Error, schemaUrl?: Response | Error) {
    return vi.fn(async (url: string | URL | Request) => {
        const reply = String(url).startsWith("/api/") ? route : schemaUrl;
        if (reply instanceof Error) throw reply;
        return reply as Response;
    }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

const request = (source: Parameters<typeof loadSchemaRun>[0]["source"]) => ({
    trsUrl,
    toolId: "demo",
    versionId: "1.0.0",
    source,
});

describe("loadSchemaRun", () => {
    it("takes the schema of the tool registry", async () => {
        const fetch = fetcher(json(result()));
        await expect(
            loadSchemaRun(request({ kind: "trs" }), fetch),
        ).resolves.toEqual({ ...result(), provenance: provenance("trs") });
        expect(fetch).toHaveBeenCalledWith(
            `/api/workflows/trs-tool-version?${new URLSearchParams({
                trs: trsUrl,
                tool: "demo",
                version: "1.0.0",
            })}`,
        );
    });

    it("sends the workflow type that the user chose", async () => {
        const fetch = fetcher(json(result()));
        await loadSchemaRun(
            { ...request({ kind: "trs" }), descriptorType: " CWL " },
            fetch,
        );
        expect(fetch).toHaveBeenCalledWith(
            `/api/workflows/trs-tool-version?${new URLSearchParams({
                trs: trsUrl,
                tool: "demo",
                version: "1.0.0",
                type: "CWL",
            })}`,
        );
    });

    it("prefers the chosen workflow type over the schema's", async () => {
        const uploaded = {
            "x-ga4gh-workflow": { descriptor_type: "WDL" },
        };
        const fetch = fetcher(json(result(null)));
        await loadSchemaRun(
            {
                ...request({ kind: "upload", text: JSON.stringify(uploaded) }),
                descriptorType: "CWL",
            },
            fetch,
        );
        expect(String(fetch.mock.calls[0][0])).toContain("type=CWL");
    });

    it("prefers an uploaded schema and takes tool, version and type from it", async () => {
        const uploaded = {
            title: "uploaded",
            "x-ga4gh-workflow": {
                trs_tool_id: "named",
                trs_version_id: "2.0.0",
                descriptor_type: "WDL",
            },
        };
        const fetch = fetcher(json(result(null)));
        const run = await loadSchemaRun(
            {
                trsUrl,
                toolId: " ",
                versionId: "",
                source: { kind: "upload", text: JSON.stringify(uploaded) },
            },
            fetch,
        );
        expect(run.schema).toEqual(uploaded);
        // the tool version comes from the tool registry's answer
        expect(run.provenance).toEqual(provenance("upload"));
        expect(fetch).toHaveBeenCalledWith(
            `/api/workflows/trs-tool-version?${new URLSearchParams({
                trs: trsUrl,
                tool: "named",
                version: "2.0.0",
                type: "WDL",
                schema: "0",
            })}`,
        );
    });

    it("fetches a schema by URL, without credentials", async () => {
        const fetch = fetcher(json(result()), json({ title: "by URL" }));
        const run = await loadSchemaRun(
            request({ kind: "url", url: "https://example.org/s.json" }),
            fetch,
        );
        expect(run.schema).toEqual({ title: "by URL" });
        expect(run.provenance).toEqual(
            provenance("url", { url: "https://example.org/s.json" }),
        );
        expect(fetch).toHaveBeenCalledWith("https://example.org/s.json", {
            credentials: "omit",
            headers: { Accept: "application/json" },
            signal: expect.any(AbortSignal),
        });
    });

    it("gives up on a schema URL that doesn't answer in time", async () => {
        const timeout = vi
            .spyOn(AbortSignal, "timeout")
            .mockReturnValue(
                AbortSignal.abort(new DOMException("late", "TimeoutError")),
            );
        const fetch = vi.fn(
            async (_: string | URL | Request, init?: RequestInit) => {
                throw init?.signal?.reason;
            },
        ) as unknown as typeof globalThis.fetch;
        await expect(
            loadSchemaRun(
                request({ kind: "url", url: "https://example.org/s.json" }),
                fetch,
            ),
        ).rejects.toThrow("The schema URL didn't answer in time.");
        expect(timeout).toHaveBeenCalledWith(SCHEMA_URL_TIMEOUT_MS);
    });

    it("stops reading a schema URL's answer above 1 MiB", async () => {
        const chunk = new Uint8Array(512 * 1024).fill(32);
        let pulled = 0;
        const body = new ReadableStream<Uint8Array>({
            pull(controller) {
                pulled += 1;
                controller.enqueue(chunk);
            },
        });
        const fetch = fetcher(json(result()), new Response(body));
        await expect(
            loadSchemaRun(
                request({ kind: "url", url: "https://example.org/s.json" }),
                fetch,
            ),
        ).rejects.toThrow("The schema is larger than 1 MiB.");
        expect(pulled).toBeLessThanOrEqual(4);
    });

    it("reads a schema URL's answer of exactly 1 MiB, split anywhere", async () => {
        // a 4-byte character split across two chunks, padded to 1 MiB
        const emoji = new TextEncoder().encode('{"t":"\u{1F600}"}');
        const bytes = new Uint8Array(1024 * 1024).fill(32);
        bytes.set(emoji);
        const body = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(bytes.slice(0, 8));
                controller.enqueue(bytes.slice(8));
                controller.close();
            },
        });
        const run = await loadSchemaRun(
            request({ kind: "url", url: "https://example.org/s.json" }),
            fetcher(json(result()), new Response(body)),
        );
        expect(run.schema).toEqual({ t: "\u{1F600}" });
    });

    it("refuses a schema URL's answer of 1 MiB and a byte", async () => {
        const body = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(new Uint8Array(1024 * 1024 + 1).fill(32));
                controller.close();
            },
        });
        await expect(
            loadSchemaRun(
                request({ kind: "url", url: "https://example.org/s.json" }),
                fetcher(json(result()), new Response(body)),
            ),
        ).rejects.toThrow("The schema is larger than 1 MiB.");
    });

    it.each([
        [
            "times out",
            new DOMException("late", "TimeoutError"),
            "The schema URL didn't answer in time.",
        ],
        ["breaks off", new TypeError("network"), "Unable to read the schema."],
    ])("reports a body that %s", async (_, error, message) => {
        const body = new ReadableStream<Uint8Array>({
            pull(controller) {
                controller.error(error);
            },
        });
        await expect(
            loadSchemaRun(
                request({ kind: "url", url: "https://example.org/s.json" }),
                fetcher(json(result()), new Response(body)),
            ),
        ).rejects.toThrow(message);
    });

    it("refuses a schema URL whose length is above 1 MiB", async () => {
        const answer = new Response("{}", {
            headers: { "Content-Length": String(2 * 1024 * 1024) },
        });
        await expect(
            loadSchemaRun(
                request({ kind: "url", url: "https://example.org/s.json" }),
                fetcher(json(result()), answer),
            ),
        ).rejects.toThrow("The schema is larger than 1 MiB.");
    });

    it("reads a schema URL's answer without a body as empty", async () => {
        await expect(
            loadSchemaRun(
                request({ kind: "url", url: "https://example.org/s.json" }),
                fetcher(json(result()), new Response(null)),
            ),
        ).rejects.toThrow("isn't JSON");
    });

    it.each([
        [
            "a schema URL that isn't HTTPS",
            request({ kind: "url", url: "http://example.org/s.json" }),
            fetcher(json(result())),
            "must be an HTTPS URL",
        ],
        [
            "an unreachable schema URL",
            request({ kind: "url", url: "https://example.org/s.json" }),
            fetcher(json(result()), new TypeError("CORS")),
            "cross-origin",
        ],
        [
            "a schema URL that fails",
            request({ kind: "url", url: "https://example.org/s.json" }),
            fetcher(json(result()), new Response("", { status: 404 })),
            "HTTP 404",
        ],
        [
            "an upload that isn't JSON",
            request({ kind: "upload", text: "{" }),
            fetcher(json(result())),
            "isn't JSON",
        ],
        [
            "no tool registry",
            { ...request({ kind: "trs" }), trsUrl: "" },
            fetcher(json(result())),
            "Choose a tool registry",
        ],
        [
            "no tool",
            { ...request({ kind: "trs" }), toolId: "" },
            fetcher(json(result())),
            "Name the tool",
        ],
        [
            "no version",
            { ...request({ kind: "upload", text: "{}" }), versionId: "" },
            fetcher(json(result())),
            "Name the tool",
        ],
        [
            "an unreachable server",
            request({ kind: "trs" }),
            fetcher(new TypeError("offline")),
            "Unable to reach Krini's server",
        ],
        [
            "an error of the route",
            request({ kind: "trs" }),
            fetcher(json({ error: "The tool version isn't there." }, 404)),
            "The tool version isn't there.",
        ],
        [
            "an error of the route without a message",
            request({ kind: "trs" }),
            fetcher(new Response("oops", { status: 500 })),
            "HTTP 500",
        ],
        [
            "a tool version without a schema",
            request({ kind: "trs" }),
            fetcher(json(result(null))),
            "has no I/O Schema",
        ],
    ])("fails with %s", async (_, choice, fetch, message) => {
        await expect(loadSchemaRun(choice, fetch)).rejects.toThrow(message);
    });

    it("uses the global fetch by default", async () => {
        const stub = vi.fn(async () => json(result()));
        vi.stubGlobal("fetch", stub);
        await expect(loadSchemaRun(request({ kind: "trs" }))).resolves.toEqual({
            ...result(),
            provenance: provenance("trs"),
        });
        expect(stub).toHaveBeenCalledOnce();
    });
});
