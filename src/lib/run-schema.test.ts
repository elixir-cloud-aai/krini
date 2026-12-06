import { describe, expect, it, vi } from "vitest";
import {
    loadRunSchema,
    provenanceFromTags,
    provenanceTags,
    runSchemaState,
    type SchemaProvenance,
    withRunTags,
} from "./run-schema";

const trsUrl = "https://trs.example.org/ga4gh/trs/v2";
const schema = { title: "Word count" };
const fromTrs: SchemaProvenance = {
    source: "trs",
    trsUrl,
    toolId: "demo",
    versionId: "1.0.0",
    descriptorType: "WDL",
};
const fromUrl: SchemaProvenance = {
    ...fromTrs,
    source: "url",
    url: "https://schemas.example.org/demo.json",
};
const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status });

/**
 * A fetch with one answer
 * @param reply Answer (an error: a network error)
 */
function fetcher(reply: Response | Error) {
    return vi.fn(async () => {
        if (reply instanceof Error) throw reply;
        return reply;
    }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

describe("provenanceTags", () => {
    it("names the tool version of a schema from the tool registry", () => {
        expect(provenanceTags(fromTrs)).toEqual({
            "io_schema.source": "trs",
            "io_schema.trs_url": trsUrl,
            "io_schema.tool_id": "demo",
            "io_schema.version_id": "1.0.0",
            "io_schema.descriptor_type": "WDL",
        });
    });

    it("adds the URL of a schema given by URL", () => {
        expect(provenanceTags(fromUrl)).toMatchObject({
            "io_schema.source": "url",
            "io_schema.url": "https://schemas.example.org/demo.json",
        });
    });
});

describe("provenanceFromTags", () => {
    it.each([
        ["a schema from the tool registry", fromTrs],
        ["a schema by URL", fromUrl],
        ["an uploaded schema", { ...fromTrs, source: "upload" }],
    ])("reads back %s", (_, provenance) => {
        expect(
            provenanceFromTags(provenanceTags(provenance as SchemaProvenance)),
        ).toEqual(provenance);
    });

    it("ignores other tags", () => {
        expect(
            provenanceFromTags({ ...provenanceTags(fromTrs), project: "x" }),
        ).toEqual(fromTrs);
    });

    it.each([
        ["no tags", undefined],
        ["tags that aren't an object", "io_schema.source=trs"],
        ["tags of a run without a schema", { project: "x" }],
        [
            "an unknown source",
            { ...provenanceTags(fromTrs), "io_schema.source": "drs" },
        ],
        [
            "a missing tool ID",
            { ...provenanceTags(fromTrs), "io_schema.tool_id": "" },
        ],
        [
            "a value that isn't a string",
            { ...provenanceTags(fromTrs), "io_schema.version_id": 1 },
        ],
        [
            "a schema URL source without a URL",
            { ...provenanceTags(fromTrs), "io_schema.source": "url" },
        ],
    ])("finds nothing in %s", (_, tags) => {
        expect(provenanceFromTags(tags)).toBeNull();
    });
});

describe("runSchemaState", () => {
    it("has none without provenance", async () => {
        const fetch = fetcher(json({}));
        await expect(runSchemaState(null, fetch)).resolves.toEqual({
            state: "none",
        });
        expect(fetch).not.toHaveBeenCalled();
    });

    it("loads the schema", async () => {
        const fetch = fetcher(json({ schema }));
        await expect(runSchemaState(fromTrs, fetch)).resolves.toEqual({
            state: "loaded",
            schema,
        });
    });

    it("says that an uploaded schema can't be found again", async () => {
        await expect(
            runSchemaState({ ...fromTrs, source: "upload" }, fetcher(json({}))),
        ).resolves.toEqual({ state: "uploaded" });
    });

    it("says that the tool version has no schema (any more)", async () => {
        await expect(
            runSchemaState(fromTrs, fetcher(json({ schema: null }))),
        ).resolves.toEqual({ state: "missing" });
    });

    it("reports why the schema can't be loaded", async () => {
        await expect(
            runSchemaState(fromTrs, fetcher(new TypeError("offline"))),
        ).resolves.toEqual({
            state: "failed",
            message: "Unable to reach Krini's server.",
        });
    });

    it("reports errors that aren't Errors", async () => {
        // an answer whose body can't even be asked for
        const fetch = vi.fn(async () => ({
            get json(): never {
                throw "odd";
            },
        })) as unknown as typeof globalThis.fetch;
        await expect(runSchemaState(fromTrs, fetch)).resolves.toEqual({
            state: "failed",
            message: "odd",
        });
    });

    it("uses the global fetch by default", async () => {
        vi.stubGlobal("fetch", fetcher(json({ schema })));
        await expect(runSchemaState(fromTrs)).resolves.toEqual({
            state: "loaded",
            schema,
        });
    });
});

describe("loadRunSchema", () => {
    it("has no schema for an uploaded one", async () => {
        const fetch = fetcher(json({}));
        await expect(
            loadRunSchema({ ...fromTrs, source: "upload" }, fetch),
        ).resolves.toBeNull();
        expect(fetch).not.toHaveBeenCalled();
    });

    it("reads the schema of the tool version through Krini's server", async () => {
        const fetch = fetcher(json({ schema }));
        await expect(loadRunSchema(fromTrs, fetch)).resolves.toEqual(schema);
        expect(fetch).toHaveBeenCalledWith(
            `/api/workflows/trs-tool-version?${new URLSearchParams({
                trs: trsUrl,
                tool: "demo",
                version: "1.0.0",
                type: "WDL",
            })}`,
        );
    });

    it("has no schema when the tool version has none", async () => {
        await expect(
            loadRunSchema(fromTrs, fetcher(json({ schema: null }))),
        ).resolves.toBeNull();
    });

    it("reads a schema by URL without credentials", async () => {
        const fetch = fetcher(json(schema));
        await expect(loadRunSchema(fromUrl, fetch)).resolves.toEqual(schema);
        expect(fetch).toHaveBeenCalledWith(
            "https://schemas.example.org/demo.json",
            expect.objectContaining({ credentials: "omit" }),
        );
    });

    it.each([
        ["the server is unreachable", fetcher(new TypeError("offline"))],
        ["the server refuses", fetcher(json({ error: "Not listed." }, 400))],
        ["the answer isn't JSON", fetcher(new Response("<html>"))],
    ])("fails when %s", async (_, fetch) => {
        await expect(loadRunSchema(fromTrs, fetch)).rejects.toThrow();
    });

    it("says why the tool registry can't be read", async () => {
        await expect(
            loadRunSchema(
                fromTrs,
                fetcher(json({ error: "Not listed." }, 400)),
            ),
        ).rejects.toThrow("Not listed.");
        await expect(
            loadRunSchema(fromTrs, fetcher(json({}, 502))),
        ).rejects.toThrow("HTTP 502");
    });

    it("refuses a schema URL that isn't https", async () => {
        const fetch = fetcher(json(schema));
        await expect(
            loadRunSchema({ ...fromUrl, url: "http://x.example.org/s" }, fetch),
        ).rejects.toThrow("HTTPS");
        expect(fetch).not.toHaveBeenCalled();
    });
});

describe("withRunTags", () => {
    it("adds the tags to every run request and keeps the user's", async () => {
        const provider = {
            runs: 0,
            async runWorkflow(request: { tags?: Record<string, string> }) {
                this.runs += 1;
                return { run_id: "r1", tags: request.tags };
            },
            async getServiceInfo() {
                return this.runs;
            },
        };
        const tagged = withRunTags(provider, { "io_schema.source": "trs" });
        await expect(
            tagged.runWorkflow({ tags: { project: "x" } }),
        ).resolves.toEqual({
            run_id: "r1",
            tags: { project: "x", "io_schema.source": "trs" },
        });
        // the provider's own methods keep their `this`
        await expect(tagged.getServiceInfo()).resolves.toBe(1);
        // and its other properties stay as they are
        expect(tagged.runs).toBe(1);
    });

    it("overrides user tags with the same names", async () => {
        const provider = {
            async runWorkflow(request: { tags?: Record<string, string> }) {
                return request.tags;
            },
        };
        await expect(
            withRunTags(provider, { "io_schema.source": "trs" }).runWorkflow({
                tags: { "io_schema.source": "upload" },
            }),
        ).resolves.toEqual({ "io_schema.source": "trs" });
        await expect(
            withRunTags(provider, { "io_schema.source": "trs" }).runWorkflow(
                {},
            ),
        ).resolves.toEqual({ "io_schema.source": "trs" });
    });
});
