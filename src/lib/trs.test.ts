import { beforeEach, describe, expect, it, vi } from "vitest";
import { http, httpError, networkError, setUp } from "@/test/routes";

const trsUrl = "https://trs.example.org/ga4gh/trs/v2";
const versionUrl = `${trsUrl}/tools/demo/versions/1.0.0`;
const schema = {
    type: "object",
    "x-ga4gh-workflow": { descriptor_type: "WDL" },
};
const descriptorUrl =
    "https://raw.githubusercontent.com/org/repo/0123456789abcdef0123456789abcdef01234567/demo.wdl";

type Reply = unknown | Error;

/**
 * Mock the TRS API and load the module
 * @param replies Replies by URL (default: a WDL tool version with a schema)
 */
async function load(replies: Record<string, Reply> = {}) {
    const defaults: Record<string, Reply> = {
        [versionUrl]: {
            id: "1.0.0",
            descriptor_type: ["WDL"],
            descriptor_type_version: { WDL: ["1.1"] },
        },
        [`${versionUrl}/WDL/files`]: [
            { file_type: "PRIMARY_DESCRIPTOR", path: "demo.wdl" },
            { file_type: "OTHER", path: "ga4gh-io.schema.json" },
        ],
        [`${versionUrl}/WDL/descriptor`]: {
            content: "version 1.1",
            url: descriptorUrl,
        },
        [`${versionUrl}/WDL/descriptor/ga4gh-io.schema.json`]: {
            content: JSON.stringify(schema),
        },
    };
    const all = { ...defaults, ...replies };
    const get = vi.spyOn(await http(), "get");
    get.mockImplementation(async (url) => {
        if (!(url in all)) throw httpError(404);
        const reply = all[url];
        if (reply instanceof Error) throw reply;
        return { status: 200, data: reply };
    });
    const trs = await import("./trs");
    return { ...trs, get };
}

beforeEach(() => {
    setUp();
});

describe("loadTrsToolVersion", () => {
    it("loads the tool version, its schema and its descriptor URL", async () => {
        const { loadTrsToolVersion, get } = await load();
        await expect(
            loadTrsToolVersion({ trsUrl, toolId: "demo", versionId: "1.0.0" }),
        ).resolves.toEqual({
            descriptorType: "WDL",
            schema,
            trsToolVersion: {
                trsUrl,
                toolId: "demo",
                versionId: "1.0.0",
                primaryDescriptorPath: "demo.wdl",
                descriptorTypeVersions: ["1.1"],
                primaryDescriptorUrl: descriptorUrl,
            },
        });
        // no redirects, a size limit and a timeout on every call
        for (const call of get.mock.calls) {
            expect(call[1]).toMatchObject({
                maxRedirects: 0,
                maxContentLength: expect.any(Number),
                timeout: expect.any(Number),
            });
        }
    });

    it("percent-encodes the ids, the type and the schema path", async () => {
        const base = `${trsUrl}/tools/a%2Fb/versions/v%201`;
        const { loadTrsToolVersion } = await load({
            [base]: { descriptor_type: ["SMK"] },
            [`${base}/SMK/files`]: [
                { file_type: "PRIMARY_DESCRIPTOR", path: "wf dir/Snakefile" },
                { file_type: "IO_SCHEMA", path: "wf dir/io schema.json" },
            ],
            [`${base}/SMK/descriptor`]: { content: "" },
            [`${base}/SMK/descriptor/wf%20dir/io%20schema.json`]: {
                content: "{}",
            },
        });
        await expect(
            loadTrsToolVersion({ trsUrl, toolId: "a/b", versionId: "v 1" }),
        ).resolves.toEqual({
            descriptorType: "SMK",
            schema: {},
            trsToolVersion: {
                trsUrl,
                toolId: "a/b",
                versionId: "v 1",
                primaryDescriptorPath: "wf dir/Snakefile",
                descriptorTypeVersions: [],
                primaryDescriptorUrl: undefined,
            },
        });
    });

    it("returns no schema when the tool version has none", async () => {
        const { loadTrsToolVersion } = await load({
            [`${versionUrl}/WDL/files`]: [
                { file_type: "PRIMARY_DESCRIPTOR", path: "demo.wdl" },
            ],
        });
        const result = await loadTrsToolVersion({
            trsUrl,
            toolId: "demo",
            versionId: "1.0.0",
        });
        expect(result.schema).toBeNull();
        expect(result.trsToolVersion.primaryDescriptorPath).toBe("demo.wdl");
    });

    it("ignores a schema file whose path leaves the tool version", async () => {
        const { loadTrsToolVersion, get } = await load({
            [`${versionUrl}/WDL/files`]: [
                { file_type: "PRIMARY_DESCRIPTOR", path: "demo.wdl" },
                { file_type: "IO_SCHEMA", path: "../../x.json" },
            ],
        });
        const result = await loadTrsToolVersion({
            trsUrl,
            toolId: "demo",
            versionId: "1.0.0",
        });
        expect(result.schema).toBeNull();
        expect(get).toHaveBeenCalledTimes(3);
    });

    it("doesn't read the schema when the caller brings one", async () => {
        const { loadTrsToolVersion, get } = await load({
            // a broken schema in the registry doesn't matter then
            [`${versionUrl}/WDL/descriptor/ga4gh-io.schema.json`]: {
                content: "{",
            },
        });
        const result = await loadTrsToolVersion({
            trsUrl,
            toolId: "demo",
            versionId: "1.0.0",
            withSchema: false,
        });
        expect(result.schema).toBeNull();
        expect(get).toHaveBeenCalledTimes(3);
    });

    it("takes the type that the caller names", async () => {
        const { loadTrsToolVersion } = await load({
            [versionUrl]: {
                descriptor_type: ["CWL", "WDL"],
                descriptor_type_version: "not an object",
            },
        });
        const result = await loadTrsToolVersion({
            trsUrl,
            toolId: "demo",
            versionId: "1.0.0",
            descriptorType: "WDL",
        });
        expect(result.descriptorType).toBe("WDL");
        expect(result.trsToolVersion.descriptorTypeVersions).toEqual([]);
    });

    it.each([
        ["an empty tool ID", { toolId: "" }, 400, "tool ID"],
        [
            "a long version ID",
            { versionId: "v".repeat(201) },
            400,
            "version ID",
        ],
        ["a control character", { toolId: "a\nb" }, 400, "tool ID"],
        ["a dot as tool ID", { toolId: "." }, 400, "tool ID"],
        ["two dots as version ID", { versionId: ".." }, 400, "version ID"],
        ["a type that isn't a word", { descriptorType: "../x" }, 400, "type"],
    ])("refuses %s", async (_, change, status, message) => {
        const { loadTrsToolVersion, get } = await load();
        const error = await loadTrsToolVersion({
            trsUrl,
            toolId: "demo",
            versionId: "1.0.0",
            ...change,
        }).catch((e) => e);
        expect(error).toMatchObject({ status });
        expect(error.message).toContain(message);
        expect(get).not.toHaveBeenCalled();
    });

    it.each([
        [
            "the version isn't there",
            { [versionUrl]: httpError(404) },
            404,
            "isn't in the tool registry",
        ],
        [
            "the files aren't there",
            { [`${versionUrl}/WDL/files`]: httpError(404) },
            404,
            "has no WDL files",
        ],
        [
            "the descriptor isn't there",
            { [`${versionUrl}/WDL/descriptor`]: httpError(404) },
            404,
            "has no WDL descriptor",
        ],
        [
            "the schema file isn't there",
            {
                [`${versionUrl}/WDL/descriptor/ga4gh-io.schema.json`]:
                    httpError(404),
            },
            404,
            "has no file ga4gh-io.schema.json",
        ],
        [
            "the registry fails",
            { [versionUrl]: httpError(500) },
            502,
            "Unable to read",
        ],
        [
            "the registry is unreachable",
            { [versionUrl]: networkError("ECONNREFUSED") },
            502,
            "Unable to read",
        ],
        [
            "the version isn't an object",
            { [versionUrl]: [] },
            502,
            "isn't a tool version",
        ],
        [
            "the version has no types",
            { [versionUrl]: { descriptor_type: "WDL" } },
            422,
            "no workflow type",
        ],
        [
            "the version has several types",
            { [versionUrl]: { descriptor_type: ["CWL", "WDL"] } },
            422,
            "several workflow types",
        ],
        [
            "the files aren't a list",
            { [`${versionUrl}/WDL/files`]: {} },
            502,
            "isn't a list of files",
        ],
        [
            "the descriptor isn't an object",
            { [`${versionUrl}/WDL/descriptor`]: "text" },
            502,
            "isn't a descriptor",
        ],
        [
            "the schema file has no content",
            { [`${versionUrl}/WDL/descriptor/ga4gh-io.schema.json`]: {} },
            422,
            "has no content",
        ],
        [
            "the schema isn't JSON",
            {
                [`${versionUrl}/WDL/descriptor/ga4gh-io.schema.json`]: {
                    content: "{",
                },
            },
            422,
            "isn't JSON",
        ],
    ])("fails when %s", async (_, replies, status, message) => {
        const { loadTrsToolVersion } = await load(replies);
        const error = await loadTrsToolVersion({
            trsUrl,
            toolId: "demo",
            versionId: "1.0.0",
        }).catch((e) => e);
        expect(error).toMatchObject({ status });
        expect(error.message).toContain(message);
    });

    it("refuses a type that the version doesn't have", async () => {
        const { loadTrsToolVersion } = await load();
        const error = await loadTrsToolVersion({
            trsUrl,
            toolId: "demo",
            versionId: "1.0.0",
            descriptorType: "CWL",
        }).catch((e) => e);
        expect(error).toMatchObject({ status: 422 });
        expect(error.message).toContain("has no CWL");
    });
});
