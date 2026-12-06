/**
 * Workflow forms from GA4GH I/O Schemas: what the workflow form needs
 * besides the Cloud Components
 *
 * The form (`ecc-client-ga4gh-wes-run-create` in schema mode) renders the
 * inputs of an I/O Schema and builds the run request from the values and
 * the TRS tool version. Krini gets the schema from the tool registry (see
 * `src/lib/trs.ts`), or the user uploads it or gives its URL; it then
 * picks the engine profile and the allowed URI schemes of file inputs for
 * the selected WES service. See "Workflows from I/O Schemas" in
 * `docs/user-guide/index.md`.
 */
import {
    conquestEngineProfile,
    type EngineProfile,
} from "@elixir-cloud/wes/utils";
import { DEFAULT_WORKFLOW_EXAMPLES, workflowExamples } from "@/lib/examples";

/** Largest schema that Krini accepts, in bytes of UTF-8 */
export const MAX_SCHEMA_BYTES = 1024 * 1024;

/** A schema that Krini can't use, with a message for the user */
export class SchemaSourceError extends Error {}

const record = (value: unknown): Record<string, unknown> =>
    value !== null && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};

/**
 * Parse the text of an I/O Schema (an upload, or the answer of its URL)
 *
 * Only the JSON is checked here; the form checks the schema against the
 * profile and shows what is wrong.
 * @param text The schema as text
 * @returns The schema
 * @throws SchemaSourceError If the text is larger than `MAX_SCHEMA_BYTES`,
 * isn't JSON or isn't a JSON object
 */
export function parseSchemaText(text: string): Record<string, unknown> {
    if (new TextEncoder().encode(text).length > MAX_SCHEMA_BYTES) {
        throw new SchemaSourceError("The schema is larger than 1 MiB.");
    }
    let schema: unknown;
    try {
        schema = JSON.parse(text);
    } catch {
        throw new SchemaSourceError("The schema isn't JSON.");
    }
    if (schema === null || typeof schema !== "object" || Array.isArray(schema))
        throw new SchemaSourceError("The schema isn't a JSON object.");
    return schema as Record<string, unknown>;
}

/** The workflow that a schema names in `x-ga4gh-workflow` */
export type SchemaWorkflow = {
    toolId?: string;
    versionId?: string;
    descriptorType?: string;
};

/**
 * Read the TRS tool version and the descriptor type that a schema names,
 * to prefill the tool registry fields for an uploaded schema
 * @param schema The schema
 * @returns What the schema names; entries that aren't strings are left out
 */
export function schemaWorkflow(schema: unknown): SchemaWorkflow {
    const block = record(record(schema)["x-ga4gh-workflow"]);
    const result: SchemaWorkflow = {};
    if (typeof block.trs_tool_id === "string")
        result.toolId = block.trs_tool_id;
    if (typeof block.trs_version_id === "string")
        result.versionId = block.trs_version_id;
    if (typeof block.descriptor_type === "string")
        result.descriptorType = block.descriptor_type;
    return result;
}

/**
 * Check the URL of a schema, which the browser fetches
 * @param value The URL as the user typed it
 * @returns The URL, if it is an HTTPS URL without credentials; else `null`
 */
export function schemaUrl(value: string): string | null {
    let url: URL;
    try {
        url = new URL(value.trim());
    } catch {
        return null;
    }
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.href;
}

/**
 * Pick the engine profile of a WES service: what the service needs in a
 * run request beyond the engine bindings of the profile
 *
 * Conquest runs workflows from GitHub repositories at a commit, not from
 * TRS, so its profile turns the TRS descriptor URL into the repository,
 * the commit and the path of the main file. It is recognised by the name
 * in its service info, which ELIXIR On-Cloud's service-info naming sets to
 * the implementation (`Conquest`).
 * @param serviceInfo Service info of the WES service
 * @returns The profile, or `null` for services that take the generic request
 */
export function engineProfileFor(serviceInfo: unknown): EngineProfile | null {
    const { name } = record(serviceInfo);
    return typeof name === "string" && name.trim().toLowerCase() === "conquest"
        ? conquestEngineProfile
        : null;
}

/**
 * Pick the URI schemes that file inputs may have: those that the WES
 * service stages (`supported_filesystem_protocols` of its service info)
 * @param serviceInfo Service info of the WES service
 * @returns The schemes, lower case and without duplicates; `undefined` (the
 * form's default) if the service lists none
 */
export function allowedSchemesFor(serviceInfo: unknown): string[] | undefined {
    const { supported_filesystem_protocols: protocols } = record(serviceInfo);
    if (!Array.isArray(protocols)) return undefined;
    const schemes = [
        ...new Set(
            protocols
                .filter((item): item is string => typeof item === "string")
                .map((item) => item.toLowerCase()),
        ),
    ];
    return schemes.length > 0 ? schemes : undefined;
}

/**
 * The demo workflow of the GA4GH I/O Schema (`examples/demo/` of
 * elixir-cloud-aai/ga4gh-io-schema), which "Use the demo workflow" puts
 * into the tool registry fields: a WDL 1.1 workflow that filters, sorts
 * and indexes aligned reads, published with its schema in ELIXIR
 * On-Cloud's tool registry (TRS-Filer) and runnable on Conquest, whose
 * profile takes its GitHub source from the TRS descriptor URL. Like the
 * built-in examples of the forms (`src/lib/examples.ts`), it is offered
 * only while the deployment has no examples of its own (see `ioSchemaDemo`)
 */
export const IO_SCHEMA_DEMO = {
    toolId: "ga4gh-io-schema-demo",
    versionId: "1.0.0",
    description:
        "I/O Schema demo (WDL 1.1): filters aligned reads by mapping quality, sorts and indexes them, and reports statistics",
} as const;

/** The demo workflow that the panel offers */
export type IoSchemaDemo = {
    toolId: string;
    versionId: string;
    description: string;
};

/**
 * The demo workflow to offer: `IO_SCHEMA_DEMO` with the built-in examples
 * (`WORKFLOW_EXAMPLES` unset), none when the deployment sets its own
 * examples, as the demo runs on the services of ELIXIR On-Cloud only
 * @param env The environment, read on the server
 * @returns The demo, or `null`
 */
export function ioSchemaDemo(
    env: Record<string, string | undefined> = process.env,
): IoSchemaDemo | null {
    // the same rule as the examples: unset, blank or unreadable settings
    // give the built-in ones
    return workflowExamples(env).examples === DEFAULT_WORKFLOW_EXAMPLES
        ? { ...IO_SCHEMA_DEMO }
        : null;
}
