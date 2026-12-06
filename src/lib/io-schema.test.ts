import { conquestEngineProfile } from "@elixir-cloud/wes/utils";
import { describe, expect, it, vi } from "vitest";
import {
    allowedSchemesFor,
    engineProfileFor,
    IO_SCHEMA_DEMO,
    ioSchemaDemo,
    MAX_SCHEMA_BYTES,
    parseSchemaText,
    SchemaSourceError,
    schemaUrl,
    schemaWorkflow,
} from "./io-schema";

describe("parseSchemaText", () => {
    it("returns the JSON object", () => {
        expect(parseSchemaText('{"type": "object"}')).toEqual({
            type: "object",
        });
    });

    it.each([
        ["not JSON", "{", "isn't JSON"],
        ["an array", "[]", "isn't a JSON object"],
        ["null", "null", "isn't a JSON object"],
        ["a string", '"schema"', "isn't a JSON object"],
    ])("refuses %s", (_, text, message) => {
        expect(() => parseSchemaText(text)).toThrow(SchemaSourceError);
        expect(() => parseSchemaText(text)).toThrow(message);
    });

    it("refuses schemas over the size limit", () => {
        const text = `{"description": "${"x".repeat(MAX_SCHEMA_BYTES)}"}`;
        expect(() => parseSchemaText(text)).toThrow("larger than 1 MiB");
    });

    it("counts bytes, not characters", () => {
        // 3 bytes per character in UTF-8
        const text = `{"d": "${"€".repeat(MAX_SCHEMA_BYTES / 3)}"}`;
        expect(() => parseSchemaText(text)).toThrow("larger than 1 MiB");
    });
});

describe("schemaWorkflow", () => {
    it("reads the TRS tool version and type of x-ga4gh-workflow", () => {
        expect(
            schemaWorkflow({
                "x-ga4gh-workflow": {
                    trs_tool_id: "demo",
                    trs_version_id: "1.0.0",
                    descriptor_type: "WDL",
                },
            }),
        ).toEqual({
            toolId: "demo",
            versionId: "1.0.0",
            descriptorType: "WDL",
        });
    });

    it.each([
        ["no block", {}],
        ["a block that isn't an object", { "x-ga4gh-workflow": [] }],
        [
            "values that aren't strings",
            {
                "x-ga4gh-workflow": {
                    trs_tool_id: 1,
                    trs_version_id: null,
                    descriptor_type: {},
                },
            },
        ],
        ["a schema that isn't an object", "schema"],
    ])("leaves out what isn't there (%s)", (_, schema) => {
        expect(schemaWorkflow(schema)).toEqual({});
    });
});

describe("schemaUrl", () => {
    it("accepts HTTPS URLs", () => {
        expect(schemaUrl(" https://example.org/schema.json ")).toBe(
            "https://example.org/schema.json",
        );
    });

    it.each([
        "",
        "not a URL",
        "http://example.org/schema.json",
        "file:///etc/passwd",
        "https://user:secret@example.org/schema.json",
    ])("refuses %j", (value) => {
        expect(schemaUrl(value)).toBeNull();
    });
});

describe("engineProfileFor", () => {
    it("uses the Conquest profile for Conquest", () => {
        expect(engineProfileFor({ name: "Conquest" })).toBe(
            conquestEngineProfile,
        );
        expect(engineProfileFor({ name: " conquest " })).toBe(
            conquestEngineProfile,
        );
    });

    it.each([
        ["another service", { name: "WESkit" }],
        ["no name", {}],
        ["no service info", null],
        ["a name that isn't a string", { name: 1 }],
    ])("uses none for %s", (_, info) => {
        expect(engineProfileFor(info)).toBeNull();
    });
});

describe("allowedSchemesFor", () => {
    it("allows the protocols that the service lists", () => {
        expect(
            allowedSchemesFor({
                supported_filesystem_protocols: ["S3", "https", 1, "s3"],
            }),
        ).toEqual(["s3", "https"]);
    });

    it.each([
        ["no list", {}],
        ["an empty list", { supported_filesystem_protocols: [] }],
        ["no service info", null],
        ["a list without strings", { supported_filesystem_protocols: [1] }],
    ])("keeps the component's default for %s", (_, info) => {
        expect(allowedSchemesFor(info)).toBeUndefined();
    });
});

describe("IO_SCHEMA_DEMO", () => {
    it("names a TRS tool version", () => {
        expect(IO_SCHEMA_DEMO).toMatchObject({
            toolId: "ga4gh-io-schema-demo",
            versionId: "1.0.0",
        });
    });
});

describe("ioSchemaDemo", () => {
    it("offers the demo with the built-in examples", () => {
        expect(ioSchemaDemo({})).toEqual(IO_SCHEMA_DEMO);
        // the built-in examples are used then too
        expect(ioSchemaDemo({ WORKFLOW_EXAMPLES: " " })).toEqual(
            IO_SCHEMA_DEMO,
        );
        expect(ioSchemaDemo({ WORKFLOW_EXAMPLES: "{" })).toEqual(
            IO_SCHEMA_DEMO,
        );
    });

    it.each([
        ["[]"],
        ['[{"name":"x"}]'],
    ])("offers none with the deployment's examples (%j)", (value) => {
        expect(ioSchemaDemo({ WORKFLOW_EXAMPLES: value })).toBeNull();
    });

    it("reads the environment by default", () => {
        vi.stubEnv("WORKFLOW_EXAMPLES", undefined);
        expect(ioSchemaDemo()).toEqual(IO_SCHEMA_DEMO);
        vi.stubEnv("WORKFLOW_EXAMPLES", "[]");
        expect(ioSchemaDemo()).toBeNull();
    });
});
