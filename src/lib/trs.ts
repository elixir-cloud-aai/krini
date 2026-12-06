/**
 * A tool version of a GA4GH Tool Registry Service (TRS), as the workflow
 * form needs it in schema mode: the descriptor type, the TRS tool version
 * reference of the Cloud Components (`TrsToolVersionRef`) and the I/O
 * Schema among the tool version's files, if it has one
 *
 * Read on Krini's server (the route `/api/workflows/trs-tool-version`),
 * as tool registries need not allow cross-origin requests, and only from
 * the tool registries of the service registry (checked by the route). The
 * schema is found as the profile proposes (`findSchemaFile`: a file of
 * type `IO_SCHEMA`, else `ga4gh-io.schema.json` of type `OTHER` next to the
 * primary descriptor).
 */
import {
    findPrimaryDescriptorPath,
    findSchemaFile,
} from "@elixir-cloud/wes/utils";
import axios from "axios";
import { axiosBase, deadline } from "@/lib/axios";
import { parseSchemaText, type SchemaSourceError } from "@/lib/io-schema";

const TIMEOUT = 10_000;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_ID_LENGTH = 200;
// TRS descriptor types are upper-case words (`CWL`, `WDL`, `NFL`, `SMK`,
// `GALAXY`, ...)
const DESCRIPTOR_TYPE = /^[A-Z][A-Z0-9_]{0,31}$/;
// C0 and C1 control characters
// biome-ignore lint/suspicious/noControlCharactersInRegex: they are refused
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** A failure, with the HTTP status that the route answers with */
export class TrsError extends Error {
    constructor(
        readonly status: number,
        message: string,
    ) {
        super(message);
    }
}

/** What the workflow form needs of a tool version */
export type TrsToolVersionResult = {
    descriptorType: string;
    /** `TrsToolVersionRef` of `@elixir-cloud/wes` */
    trsToolVersion: {
        trsUrl: string;
        toolId: string;
        versionId: string;
        primaryDescriptorPath: string | null;
        descriptorTypeVersions: string[];
        primaryDescriptorUrl?: string;
    };
    /** The I/O Schema, or `null` if the tool version has none or it
     * wasn't asked for */
    schema: Record<string, unknown> | null;
};

type Request = {
    /** Base URL of the TRS API, checked by the caller */
    trsUrl: string;
    toolId: string;
    versionId: string;
    /** Descriptor type; else the tool version's only one */
    descriptorType?: string;
    /** Whether to read the tool version's schema (default: yes); not when
     * the user brings one */
    withSchema?: boolean;
};

const record = (value: unknown): Record<string, unknown> | null =>
    value !== null && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : null;
const strings = (value: unknown) =>
    Array.isArray(value)
        ? value.filter((item): item is string => typeof item === "string")
        : [];
const segment = (value: string) => encodeURIComponent(value);

function checkId(value: string, name: string) {
    if (
        value.length === 0 ||
        value.length > MAX_ID_LENGTH ||
        CONTROL.test(value) ||
        value === "." ||
        value === ".."
    ) {
        throw new TrsError(
            400,
            `The ${name} must have 1 to ${MAX_ID_LENGTH} characters, no control characters, and must not be "." or "..".`,
        );
    }
}

/**
 * Get a JSON document of the tool registry
 * @param url URL of the document
 * @param notFound Message for a document that the registry doesn't have
 * @returns The document
 * @throws TrsError 404 if the registry doesn't have it, 502 if it can't
 * be read
 */
async function get(
    url: string,
    notFound = "The tool version isn't in the tool registry.",
): Promise<unknown> {
    try {
        const { data } = await axiosBase.get<unknown>(url, {
            headers: { Accept: "application/json" },
            timeout: TIMEOUT,
            signal: deadline(TIMEOUT),
            maxContentLength: MAX_BYTES,
            maxRedirects: 0,
        });
        return data;
    } catch (error) {
        if (axios.isAxiosError(error) && error.response?.status === 404) {
            throw new TrsError(404, notFound);
        }
        throw new TrsError(502, "Unable to read the tool registry.");
    }
}

/**
 * Load a tool version for the workflow form
 * @param request The tool registry, the tool version and, optionally, the
 * descriptor type
 * @returns The descriptor type, the TRS tool version reference and the
 * schema
 * @throws TrsError For invalid ids (400), a tool version that isn't there
 * (404), a type that can't be chosen or a schema that isn't JSON (422),
 * and answers of the registry that can't be read or used (502)
 */
export async function loadTrsToolVersion({
    trsUrl,
    toolId,
    versionId,
    descriptorType,
    withSchema = true,
}: Request): Promise<TrsToolVersionResult> {
    checkId(toolId, "tool ID");
    checkId(versionId, "version ID");
    if (descriptorType !== undefined && !DESCRIPTOR_TYPE.test(descriptorType))
        throw new TrsError(400, "The workflow type isn't a TRS type.");

    const base = `${trsUrl}/tools/${segment(toolId)}/versions/${segment(versionId)}`;
    const version = record(await get(base));
    if (version === null)
        throw new TrsError(
            502,
            "The tool registry's answer isn't a tool version.",
        );

    const types = strings(version.descriptor_type);
    let type: string;
    if (descriptorType !== undefined) {
        if (!types.includes(descriptorType))
            throw new TrsError(
                422,
                `The tool version has no ${descriptorType} workflow.`,
            );
        type = descriptorType;
    } else if (types.length === 1) {
        [type] = types;
    } else {
        throw new TrsError(
            422,
            types.length === 0
                ? "The tool version names no workflow type."
                : "The tool version has several workflow types: choose one.",
        );
    }

    const files = await get(
        `${base}/${segment(type)}/files`,
        `The tool version has no ${type} files in the tool registry.`,
    );
    if (!Array.isArray(files))
        throw new TrsError(
            502,
            "The tool registry's answer isn't a list of files.",
        );

    const descriptor = record(
        await get(
            `${base}/${segment(type)}/descriptor`,
            `The tool version has no ${type} descriptor in the tool registry.`,
        ),
    );
    if (descriptor === null)
        throw new TrsError(
            502,
            "The tool registry's answer isn't a descriptor.",
        );

    const schemaFile = withSchema ? findSchemaFile(files) : null;
    let schema: Record<string, unknown> | null = null;
    if (schemaFile !== null) {
        // findSchemaFile ignores paths with ".." parts
        const path = schemaFile.path
            .split("/")
            .filter((part) => part !== "")
            .map(segment)
            .join("/");
        const wrapper = record(
            await get(
                `${base}/${segment(type)}/descriptor/${path}`,
                `The tool version has no file ${schemaFile.path} in the tool registry.`,
            ),
        );
        if (typeof wrapper?.content !== "string")
            throw new TrsError(
                422,
                "The I/O Schema of the tool version has no content.",
            );
        try {
            schema = parseSchemaText(wrapper.content);
        } catch (error) {
            throw new TrsError(
                422,
                `The tool registry's I/O Schema can't be used: ${(error as SchemaSourceError).message}`,
            );
        }
    }

    return {
        descriptorType: type,
        schema,
        trsToolVersion: {
            trsUrl,
            toolId,
            versionId,
            primaryDescriptorPath: findPrimaryDescriptorPath(files),
            descriptorTypeVersions: strings(
                record(version.descriptor_type_version)?.[type],
            ),
            primaryDescriptorUrl:
                typeof descriptor.url === "string" ? descriptor.url : undefined,
        },
    };
}
