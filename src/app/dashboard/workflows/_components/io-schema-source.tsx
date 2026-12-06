"use client";
import { FileJson, LoaderCircle } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { type IoSchemaDemo, MAX_SCHEMA_BYTES } from "@/lib/io-schema";
import {
    loadSchemaRun,
    type SchemaRun,
    type SchemaSource,
} from "@/lib/schema-run";
import type { TrsServer } from "@/lib/trs-registry";

type Props = {
    /** Whether the form is in schema mode */
    active: boolean;
    /** Switch the form to schema mode with the loaded schema */
    onLoad: (run: SchemaRun) => void;
    /** Switch the form back to the plain WES form */
    onClear: () => void;
    /** The demo workflow to offer, or none */
    demo: IoSchemaDemo | null;
};

type SourceKind = SchemaSource["kind"];

/** Workflow types of the TRS spec; empty: the tool version's only one */
const DESCRIPTOR_TYPES = ["CWL", "WDL", "NFL", "SMK", "GALAXY"];

const SOURCES: { kind: SourceKind; label: string }[] = [
    { kind: "trs", label: "From the tool registry" },
    { kind: "upload", label: "Upload" },
    { kind: "url", label: "URL" },
];

/**
 * The panel "Workflow from a tool registry": a tool registry of the
 * service registry, a tool version and where its I/O Schema comes from.
 * Loading it switches the workflow form to schema mode; without it, the
 * plain WES form is used
 */
export function IoSchemaSource({ active, onLoad, onClear, demo }: Props) {
    const id = useId();
    const [servers, setServers] = useState<TrsServer[] | null>(null);
    const [trsUrl, setTrsUrl] = useState("");
    const [toolId, setToolId] = useState("");
    const [versionId, setVersionId] = useState("");
    const [descriptorType, setDescriptorType] = useState("");
    const [kind, setKind] = useState<SourceKind>("trs");
    const [file, setFile] = useState<File | null>(null);
    const [url, setUrl] = useState("");
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // the tool registries couldn't be listed; a retry lists them again
    const [listFailed, setListFailed] = useState(false);
    const [listing, setListing] = useState(0);
    // the latest load: an older one that ends later is ignored
    const loads = useRef(0);
    // a load that ends after the panel is gone applies nothing
    useEffect(
        () => () => {
            loads.current += 1;
        },
        [],
    );

    // biome-ignore lint/correctness/useExhaustiveDependencies: a new value of listing retries the list
    useEffect(() => {
        let cancelled = false;
        setListFailed(false);
        fetch("/api/workflows/get-trs-servers")
            .then((res) => {
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                return res.json();
            })
            .then((data: unknown) => {
                if (cancelled) return;
                const list = Array.isArray(data) ? (data as TrsServer[]) : [];
                setServers(list);
                if (list.length > 0) setTrsUrl((value) => value || list[0].url);
            })
            .catch(() => {
                if (cancelled) return;
                setServers([]);
                setListFailed(true);
            });
        return () => {
            cancelled = true;
        };
    }, [listing]);

    /**
     * Apply a change of the selection: a pending load no longer applies,
     * and a loaded form of the old selection is dropped, so that the form
     * never runs another workflow than the panel names
     * @param apply The change
     * @param keepType Whether a chosen workflow type still applies
     */
    const change = (apply: () => void, keepType = false) => {
        apply();
        if (!keepType) setDescriptorType("");
        loads.current += 1;
        setLoading(false);
        if (active) onClear();
    };

    const load = async () => {
        const mine = ++loads.current;
        const current = () => loads.current === mine;
        setLoading(true);
        setError(null);
        try {
            let source: SchemaSource;
            if (kind === "upload") {
                if (!file) throw new Error("Choose a schema file.");
                // don't read a huge file into the tab
                if (file.size > MAX_SCHEMA_BYTES)
                    throw new Error("The schema is larger than 1 MiB.");
                source = { kind, text: await file.text() };
            } else if (kind === "url") {
                source = { kind, url };
            } else {
                source = { kind };
            }
            const run = await loadSchemaRun({
                trsUrl,
                toolId,
                versionId,
                descriptorType,
                source,
            });
            if (current()) onLoad(run);
        } catch (err) {
            if (current())
                setError(err instanceof Error ? err.message : String(err));
        } finally {
            if (current()) setLoading(false);
        }
    };

    if (servers !== null && servers.length === 0 && !active && !listFailed)
        return null;

    return (
        <section
            aria-labelledby={`${id}-title`}
            className="rounded-lg border bg-muted/30 p-4 space-y-3 text-sm"
        >
            <div className="flex items-start gap-3">
                <FileJson className="size-5 text-muted-foreground shrink-0 mt-0.5" />
                <div>
                    <h3 id={`${id}-title`} className="font-medium">
                        Workflow from a tool registry
                    </h3>
                    <p className="text-muted-foreground mt-1">
                        Load a workflow with its GA4GH I/O Schema to fill in its
                        inputs in a form; Krini builds the run request. Without
                        a schema, use the form below as it is.
                    </p>
                </div>
            </div>
            <div className="grid gap-3 md:grid-cols-3">
                <div className="space-y-1">
                    <label
                        htmlFor={`${id}-trs`}
                        className="block text-xs text-muted-foreground"
                    >
                        Tool registry
                    </label>
                    <select
                        id={`${id}-trs`}
                        className="h-9 w-full rounded-md border bg-background px-2"
                        value={trsUrl}
                        onChange={(e) =>
                            change(() => setTrsUrl(e.target.value))
                        }
                        disabled={servers === null}
                    >
                        {servers === null && (
                            <option value="">Loading...</option>
                        )}
                        {servers?.map((server) => (
                            <option key={server.url} value={server.url}>
                                {server.name || server.url}
                            </option>
                        ))}
                    </select>
                </div>
                <div className="space-y-1">
                    <label
                        htmlFor={`${id}-tool`}
                        className="block text-xs text-muted-foreground"
                    >
                        Tool ID
                    </label>
                    <Input
                        id={`${id}-tool`}
                        value={toolId}
                        onChange={(e) =>
                            // a type chosen for another tool doesn't apply
                            change(() => setToolId(e.target.value))
                        }
                        placeholder={kind === "trs" ? "" : "as in the schema"}
                    />
                </div>
                <div className="space-y-1">
                    <label
                        htmlFor={`${id}-version`}
                        className="block text-xs text-muted-foreground"
                    >
                        Version ID
                    </label>
                    <Input
                        id={`${id}-version`}
                        value={versionId}
                        onChange={(e) =>
                            change(() => setVersionId(e.target.value))
                        }
                        placeholder={kind === "trs" ? "" : "as in the schema"}
                    />
                </div>
            </div>
            <div className="space-y-1 md:w-1/3">
                <label
                    htmlFor={`${id}-type`}
                    className="block text-xs text-muted-foreground"
                >
                    Workflow type
                </label>
                <select
                    id={`${id}-type`}
                    className="h-9 w-full rounded-md border bg-background px-2"
                    value={descriptorType}
                    onChange={(e) =>
                        change(() => setDescriptorType(e.target.value), true)
                    }
                >
                    <option value="">The tool version's only one</option>
                    {DESCRIPTOR_TYPES.map((type) => (
                        <option key={type} value={type}>
                            {type}
                        </option>
                    ))}
                </select>
            </div>
            <fieldset className="flex flex-wrap items-center gap-3">
                <legend className="sr-only">I/O Schema</legend>
                <span className="text-muted-foreground">I/O Schema:</span>
                {SOURCES.map((source) => (
                    <label
                        key={source.kind}
                        className="flex items-center gap-1"
                    >
                        <input
                            type="radio"
                            name={`${id}-source`}
                            checked={kind === source.kind}
                            onChange={() =>
                                change(() => setKind(source.kind), true)
                            }
                        />
                        {source.label}
                    </label>
                ))}
            </fieldset>
            {kind === "upload" && (
                <Input
                    type="file"
                    accept="application/json,.json"
                    aria-label="Schema file"
                    onChange={(e) => {
                        const next = e.target.files?.[0] ?? null;
                        // a cancelled picker leaves the selection as it is
                        if (next !== null && next !== file)
                            change(() => setFile(next), true);
                    }}
                />
            )}
            {kind === "url" && (
                <Input
                    type="url"
                    aria-label="Schema URL"
                    placeholder="https://..."
                    value={url}
                    onChange={(e) => change(() => setUrl(e.target.value), true)}
                />
            )}
            <div className="flex flex-wrap items-center gap-2">
                <Button type="button" onClick={load} disabled={loading}>
                    {loading && (
                        <LoaderCircle className="size-4 animate-spin" />
                    )}
                    Load workflow
                </Button>
                {demo && (
                    <Button
                        type="button"
                        variant="outline"
                        title={demo.description}
                        onClick={() =>
                            change(() => {
                                setToolId(demo.toolId);
                                setVersionId(demo.versionId);
                                setKind("trs");
                            })
                        }
                    >
                        Use the demo workflow
                    </Button>
                )}
                {active && (
                    <Button
                        type="button"
                        variant="ghost"
                        onClick={() => change(() => {}, true)}
                    >
                        Use the plain form
                    </Button>
                )}
            </div>
            {listFailed && (
                <div role="alert" className="flex items-center gap-2">
                    <span className="text-destructive">
                        The tool registries can't be listed.
                    </span>
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                            setServers(null);
                            setListing((count) => count + 1);
                        }}
                    >
                        Try again
                    </Button>
                </div>
            )}
            {error && (
                <p role="alert" className="text-destructive">
                    {error}
                </p>
            )}
        </section>
    );
}
