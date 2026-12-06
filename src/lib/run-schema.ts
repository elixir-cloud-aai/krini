/**
 * The I/O Schema of a workflow run (krini#132)
 *
 * When Krini starts a run from an I/O Schema, it records where the schema
 * came from in the run's WES tags (`io_schema.*`): the tool registry, tool,
 * version and workflow type, and the schema's URL if the user gave one.
 * The run view reads them back to find the schema again and show the
 * run's outputs by it. An uploaded schema can't be found again, so its
 * runs (and runs without these tags) show their outputs without hints.
 *
 * The tags are hints, not proof: the run's owner can set them. Schemas are
 * read the same way as for the form: from tool registries that the
 * service registry lists (through Krini's server), or by an HTTPS URL from
 * the browser without credentials.
 */
import { parseSchemaText, SchemaSourceError } from "@/lib/io-schema";
import { fetchSchemaText } from "@/lib/schema-run";

/** Where the schema of a run came from */
export type SchemaProvenance = {
    /** From the tool registry, by URL, or uploaded */
    source: "trs" | "url" | "upload";
    /** The TRS tool version that the run request names */
    trsUrl: string;
    toolId: string;
    versionId: string;
    descriptorType: string;
    /** URL of the schema, for `source: "url"` */
    url?: string;
};

/** Names of the run tags, by field of `SchemaProvenance` */
const TAGS = {
    source: "io_schema.source",
    trsUrl: "io_schema.trs_url",
    toolId: "io_schema.tool_id",
    versionId: "io_schema.version_id",
    descriptorType: "io_schema.descriptor_type",
    url: "io_schema.url",
} as const;

const SOURCES: readonly string[] = ["trs", "url", "upload"];

/**
 * Tags that record where a run's schema came from
 * @param provenance Where the schema came from
 * @returns WES run tags
 */
export function provenanceTags(
    provenance: SchemaProvenance,
): Record<string, string> {
    const tags: Record<string, string> = {
        [TAGS.source]: provenance.source,
        [TAGS.trsUrl]: provenance.trsUrl,
        [TAGS.toolId]: provenance.toolId,
        [TAGS.versionId]: provenance.versionId,
        [TAGS.descriptorType]: provenance.descriptorType,
    };
    if (provenance.url !== undefined) tags[TAGS.url] = provenance.url;
    return tags;
}

/**
 * Read back where a run's schema came from
 * @param tags The tags of the run request
 * @returns Where the schema came from, or `null` if the tags don't say
 */
export function provenanceFromTags(tags: unknown): SchemaProvenance | null {
    if (typeof tags !== "object" || tags === null) return null;
    const read = (name: string) => {
        const value = (tags as Record<string, unknown>)[name];
        return typeof value === "string" && value !== "" ? value : null;
    };
    const source = read(TAGS.source);
    const trsUrl = read(TAGS.trsUrl);
    const toolId = read(TAGS.toolId);
    const versionId = read(TAGS.versionId);
    const descriptorType = read(TAGS.descriptorType);
    const url = read(TAGS.url);
    if (
        source === null ||
        !SOURCES.includes(source) ||
        trsUrl === null ||
        toolId === null ||
        versionId === null ||
        descriptorType === null ||
        (source === "url" && url === null)
    )
        return null;
    return {
        source: source as SchemaProvenance["source"],
        trsUrl,
        toolId,
        versionId,
        descriptorType,
        ...(source === "url" ? { url: url as string } : {}),
    };
}

/** The I/O Schema of a run shown, if Krini can find it again (#132) */
export type RunSchema =
    | { state: "none" }
    | { state: "loaded"; schema: Record<string, unknown> }
    | { state: "uploaded" }
    | { state: "missing" }
    | { state: "failed"; message: string };

/**
 * Get the schema state of the run view from the run's provenance
 * @param provenance Where the schema came from, or `null` (no tags)
 * @param fetcher `fetch`, replaceable in tests
 * @returns The state; never throws
 */
export async function runSchemaState(
    provenance: SchemaProvenance | null,
    fetcher: typeof fetch = fetch,
): Promise<RunSchema> {
    if (provenance === null) return { state: "none" };
    try {
        const schema = await loadRunSchema(provenance, fetcher);
        if (schema !== null) return { state: "loaded", schema };
        // uploaded: not kept anywhere; else the tool version has none (now)
        return provenance.source === "upload"
            ? { state: "uploaded" }
            : { state: "missing" };
    } catch (error) {
        return {
            state: "failed",
            message: error instanceof Error ? error.message : String(error),
        };
    }
}

/**
 * Find a run's schema again
 * @param provenance Where the schema came from
 * @param fetcher `fetch`, replaceable in tests
 * @returns The schema, or `null` if it can't be found again (uploaded, or
 * the tool version has none)
 * @throws SchemaSourceError With a message for the user
 */
export async function loadRunSchema(
    provenance: SchemaProvenance,
    fetcher: typeof fetch = fetch,
): Promise<Record<string, unknown> | null> {
    if (provenance.source === "upload") return null;
    if (provenance.source === "url")
        return parseSchemaText(
            await fetchSchemaText(provenance.url as string, fetcher),
        );

    const params = new URLSearchParams({
        trs: provenance.trsUrl,
        tool: provenance.toolId,
        version: provenance.versionId,
        type: provenance.descriptorType,
    });
    let response: Response;
    try {
        response = await fetcher(`/api/workflows/trs-tool-version?${params}`);
    } catch {
        throw new SchemaSourceError("Unable to reach Krini's server.");
    }
    const body: unknown = await response.json().catch(() => null);
    const record =
        typeof body === "object" && body !== null
            ? (body as { error?: unknown; schema?: unknown })
            : null;
    if (!response.ok || record === null) {
        throw new SchemaSourceError(
            typeof record?.error === "string"
                ? record.error
                : `Unable to load the I/O Schema (HTTP ${response.status}).`,
        );
    }
    const { schema } = record;
    return typeof schema === "object" && schema !== null
        ? (schema as Record<string, unknown>)
        : null;
}

/**
 * A WES provider that adds tags to every run request
 *
 * The tags override user tags of the same names, so that the recorded
 * provenance is the one Krini used.
 * @param provider The provider
 * @param tags The tags to add
 * @returns The provider with `runWorkflow` wrapped
 */
export function withRunTags<
    P extends {
        runWorkflow(request: R): Promise<unknown>;
    },
    R extends { tags?: Record<string, string> } = Parameters<
        P["runWorkflow"]
    >[0],
>(provider: P, tags: Record<string, string>): P {
    return new Proxy(provider, {
        get(target, property, receiver) {
            if (property === "runWorkflow")
                return (request: R) =>
                    target.runWorkflow({
                        ...request,
                        tags: { ...request.tags, ...tags },
                    });
            const value = Reflect.get(target, property, receiver);
            return typeof value === "function" ? value.bind(target) : value;
        },
    });
}
