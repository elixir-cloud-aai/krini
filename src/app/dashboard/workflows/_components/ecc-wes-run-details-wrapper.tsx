"use client";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useWESProvider } from "@/hooks";
import { withSelfHostedAce } from "@/lib/ace-workers";
import { RunFilesOutputProvider } from "@/lib/run-files";
import {
    loadRunSchema,
    provenanceFromTags,
    type SchemaProvenance,
} from "@/lib/run-schema";
import { useWESStore } from "@/stores/wes";
import { WESServerList } from "./wes-server-list";

const ECCClientGa4ghWesRun = dynamic(
    () =>
        import("@elixir-cloud/wes/react").then(
            (mod) => withSelfHostedAce(mod).ECCClientGa4ghWesRun,
        ),
    {
        ssr: false,
        loading: () => (
            <div className="p-4 text-sm text-muted-foreground">
                Loading workflow run...
            </div>
        ),
    },
);

/** The I/O Schema of the run, if Krini can find it again (#132) */
type RunSchema =
    | { state: "none" }
    | { state: "loaded"; schema: Record<string, unknown> }
    | { state: "uploaded" }
    | { state: "failed"; message: string };

/**
 * Find the I/O Schema of the run shown, from the tags of its run request
 * @returns The schema state and the handler of `ecc-run-log-changed`
 */
function useRunSchema() {
    const [runSchema, setRunSchema] = useState<RunSchema>({ state: "none" });
    // the run log is reported again on every refresh: load once per source
    const loaded = useRef<string | null>(null);

    const onRunLog = useCallback((event: Event) => {
        const { runLog } = (event as CustomEvent<{ runLog?: unknown }>).detail;
        const request = (runLog as { request?: { tags?: unknown } } | null)
            ?.request;
        const provenance = provenanceFromTags(request?.tags);
        const key = JSON.stringify(provenance);
        if (key === loaded.current) return;
        loaded.current = key;
        if (provenance === null) {
            setRunSchema({ state: "none" });
            return;
        }
        load(provenance).then((next) => {
            // a newer run log may have named another source meanwhile
            if (loaded.current === key) setRunSchema(next);
        });
    }, []);

    return { runSchema, onRunLog };
}

async function load(provenance: SchemaProvenance): Promise<RunSchema> {
    try {
        const schema = await loadRunSchema(provenance);
        if (schema !== null) return { state: "loaded", schema };
        return provenance.source === "upload"
            ? { state: "uploaded" }
            : { state: "none" };
    } catch (error) {
        return {
            state: "failed",
            message: error instanceof Error ? error.message : String(error),
        };
    }
}

/**
 * Says why the outputs are shown without the hints of the run's schema
 * @param props.runSchema The schema state
 */
function RunSchemaNotice({ runSchema }: { runSchema: RunSchema }) {
    const text =
        runSchema.state === "uploaded"
            ? "This run was started from an uploaded I/O Schema, which Krini can't find again: its outputs are shown as the service reports them."
            : runSchema.state === "failed"
              ? `The I/O Schema of this run can't be loaded (${runSchema.message}): its outputs are shown as the service reports them.`
              : null;
    if (text === null) return null;
    return (
        <output className="block text-sm text-muted-foreground">{text}</output>
    );
}

/**
 * Details of a workflow run: its state, logs and outputs
 *
 * The run belongs to the service of the link (`serviceId`, the registry
 * ID), which is selected from the registry list. Without a service in the
 * link, the current selection is used, with a selector to change it.
 * Output files that the service names by its run-files route
 * (`runs/{run_id}/files/{key}`) can be downloaded and previewed
 * (`RunFilesOutputProvider`); other outputs are shown with their URIs.
 * @param props.runId ID of the workflow run
 * @param props.serviceId Registry ID of the run's service, if known
 */
export function ECCClientGa4ghWesRunClient({
    runId,
    serviceId,
}: {
    runId: string;
    serviceId?: string;
}) {
    const servers = useWESStore((state) => state.servers);
    const serversLoaded = useWESStore((state) => state.serversLoaded);
    const selectedServer = useWESStore((state) => state.selectedServer);
    const setSelectedServer = useWESStore((state) => state.setSelectedServer);
    const { wesProvider } = useWESProvider();
    const { runSchema, onRunLog } = useRunSchema();
    const outputProvider = useMemo(
        () =>
            selectedServer
                ? new RunFilesOutputProvider(selectedServer)
                : undefined,
        [selectedServer],
    );

    // only services of the (https-only) registry list can be selected
    const linked = serviceId
        ? servers.find((server) => server.id === serviceId)
        : undefined;

    useEffect(() => {
        if (linked && linked.url !== selectedServer)
            setSelectedServer(linked.url);
    }, [linked, selectedServer, setSelectedServer]);

    if (serviceId && serversLoaded && !linked) {
        return (
            <p className="p-4 text-sm text-muted-foreground text-center">
                The service of this run isn't in the list of WES instances.
            </p>
        );
    }

    if (!serviceId && !selectedServer) {
        return (
            <div className="flex flex-col items-center gap-2 p-4 text-sm text-muted-foreground">
                <WESServerList />
                Select the WES instance of the run to view it.
            </div>
        );
    }

    if (!wesProvider || (serviceId && linked?.url !== selectedServer)) {
        // loads the registry list, which the link's service comes from
        return <WESServerList />;
    }

    const name = servers.find((server) => server.url === selectedServer)?.name;

    return (
        <div className="space-y-2">
            {/* a link without a service uses the current selection, which
            the user can change if the run is on another service */}
            {serviceId ? null : <WESServerList />}
            {name ? (
                <p className="text-sm text-muted-foreground">
                    WES instance: {name}
                </p>
            ) : null}
            <RunSchemaNotice runSchema={runSchema} />
            <ECCClientGa4ghWesRun
                key={`${selectedServer} ${runId}`}
                provider={wesProvider}
                runId={runId}
                onEccRunLogChanged={onRunLog}
                outputProvider={outputProvider}
                ioSchema={
                    runSchema.state === "loaded" ? runSchema.schema : undefined
                }
            />
        </div>
    );
}
