/**
 * What the workflow form needs for schema mode, from the user's choice in
 * the "Workflow from a tool registry" panel: the I/O Schema and the TRS
 * tool version to run
 *
 * The tool version always comes from a tool registry of the service
 * registry (the route `/api/workflows/trs-tool-version`), as the run
 * request names the workflow by its TRS URL. The schema comes with it, or
 * the user uploads it or gives its URL (fetched by the browser, without
 * credentials); tool and version default to those that the schema names.
 */
import {
    MAX_SCHEMA_BYTES,
    parseSchemaText,
    SchemaSourceError,
    schemaUrl,
    schemaWorkflow,
} from "@/lib/io-schema";
import type { SchemaProvenance } from "@/lib/run-schema";
import type { TrsToolVersionResult } from "@/lib/trs";

/** Where the schema comes from */
export type SchemaSource =
    | { kind: "trs" }
    | { kind: "upload"; text: string }
    | { kind: "url"; url: string };

export type SchemaRunRequest = {
    /** URL of the tool registry, from `/api/workflows/get-trs-servers` */
    trsUrl: string;
    /** Tool and version; empty: those that the schema names */
    toolId: string;
    versionId: string;
    /** Workflow type (TRS descriptor type); empty: the schema's, else the
     * tool version's only one */
    descriptorType?: string;
    source: SchemaSource;
};

/** The schema and the tool version, for `ecc-client-ga4gh-wes-run-create` */
export type SchemaRun = TrsToolVersionResult & {
    schema: Record<string, unknown>;
    /** Where the schema came from, recorded in the run's tags */
    provenance: SchemaProvenance;
};

type Fetch = typeof fetch;

/** How long the browser waits for a schema URL to answer */
export const SCHEMA_URL_TIMEOUT_MS = 15_000;

/**
 * Read a response as text, up to `MAX_SCHEMA_BYTES`
 * @param response The response of the schema URL
 * @returns The text
 * @throws SchemaSourceError If the response is larger
 */
async function limitedText(response: Response): Promise<string> {
    const tooLarge = () =>
        new SchemaSourceError("The schema is larger than 1 MiB.");
    if (Number(response.headers.get("Content-Length")) > MAX_SCHEMA_BYTES)
        throw tooLarge();
    if (response.body === null) return "";
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_SCHEMA_BYTES) {
            await reader.cancel();
            throw tooLarge();
        }
        chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
    }
    return new TextDecoder().decode(bytes);
}

/**
 * Fetch a schema by its URL, from the browser and without credentials
 * @param value URL of the schema
 * @param fetcher `fetch`, replaceable in tests
 * @returns The text of the schema
 * @throws SchemaSourceError If the URL isn't an HTTPS URL or the schema
 * can't be fetched
 */
export async function fetchSchemaText(
    value: string,
    fetcher: Fetch = fetch,
): Promise<string> {
    const url = schemaUrl(value);
    if (url === null)
        throw new SchemaSourceError("The schema URL must be an HTTPS URL.");
    let response: Response;
    try {
        response = await fetcher(url, {
            credentials: "omit",
            headers: { Accept: "application/json" },
            signal: AbortSignal.timeout(SCHEMA_URL_TIMEOUT_MS),
        });
    } catch (err) {
        if (err instanceof DOMException && err.name === "TimeoutError")
            throw new SchemaSourceError(
                "The schema URL didn't answer in time.",
            );
        throw new SchemaSourceError(
            "Unable to fetch the schema (it must allow cross-origin requests).",
        );
    }
    if (!response.ok)
        throw new SchemaSourceError(
            `Unable to fetch the schema (HTTP ${response.status}).`,
        );
    try {
        return await limitedText(response);
    } catch (err) {
        if (err instanceof SchemaSourceError) throw err;
        // the timeout covers the body too
        if (err instanceof DOMException && err.name === "TimeoutError")
            throw new SchemaSourceError(
                "The schema URL didn't answer in time.",
            );
        throw new SchemaSourceError("Unable to read the schema.");
    }
}

async function schemaText(source: SchemaSource, fetcher: Fetch) {
    if (source.kind === "upload") return source.text;
    if (source.kind === "trs") return null;
    return fetchSchemaText(source.url, fetcher);
}

/**
 * Get the schema and the tool version for schema mode
 * @param request The user's choice
 * @param fetcher `fetch`, replaceable in tests
 * @returns The schema and the tool version
 * @throws SchemaSourceError With a message for the user
 */
export async function loadSchemaRun(
    request: SchemaRunRequest,
    fetcher: Fetch = fetch,
): Promise<SchemaRun> {
    const text = await schemaText(request.source, fetcher);
    const ownSchema = text === null ? null : parseSchemaText(text);
    const named = schemaWorkflow(ownSchema);
    const toolId = request.toolId.trim() || named.toolId || "";
    const versionId = request.versionId.trim() || named.versionId || "";
    if (!request.trsUrl) throw new SchemaSourceError("Choose a tool registry.");
    if (!toolId || !versionId)
        throw new SchemaSourceError("Name the tool and its version.");

    const params = new URLSearchParams({
        trs: request.trsUrl,
        tool: toolId,
        version: versionId,
    });
    const descriptorType =
        request.descriptorType?.trim() || named.descriptorType;
    if (descriptorType) params.set("type", descriptorType);
    // the tool registry's schema isn't needed (nor read) then
    if (ownSchema !== null) params.set("schema", "0");
    let response: Response;
    try {
        response = await fetcher(`/api/workflows/trs-tool-version?${params}`);
    } catch {
        throw new SchemaSourceError("Unable to reach Krini's server.");
    }
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
        const error = (body as { error?: unknown } | null)?.error;
        throw new SchemaSourceError(
            typeof error === "string"
                ? error
                : `Unable to load the tool version (HTTP ${response.status}).`,
        );
    }
    const result = body as TrsToolVersionResult;
    const schema = ownSchema ?? result.schema;
    if (schema === null)
        throw new SchemaSourceError(
            "The tool version has no I/O Schema: upload it, give its URL or use the plain form.",
        );
    const { source } = request;
    const provenance: SchemaProvenance = {
        source: source.kind,
        trsUrl: result.trsToolVersion.trsUrl,
        toolId: result.trsToolVersion.toolId,
        versionId: result.trsToolVersion.versionId,
        descriptorType: result.descriptorType,
        ...(source.kind === "url" ? { url: source.url.trim() } : {}),
    };
    return { ...result, schema, provenance };
}
