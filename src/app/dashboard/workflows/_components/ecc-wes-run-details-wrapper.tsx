"use client";
import { RefreshCw } from "lucide-react";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useWESProvider } from "@/hooks";
import { withSelfHostedAce } from "@/lib/ace-workers";
import { RunFilesOutputProvider } from "@/lib/run-files";
import {
    isFinalRunState,
    RUN_REFRESH_MS,
    refreshesRun,
} from "@/lib/run-refresh";
import {
    provenanceFromTags,
    type RunSchema,
    runSchemaState,
} from "@/lib/run-schema";
import { BROWSER_UNREACHABLE_REASON } from "@/lib/service-availability";
import type { TokenWesProvider } from "@/lib/service-providers";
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

/** How often a failed schema load is tried again (on run-log refreshes, so
 * only while the run hasn't ended) */
const SCHEMA_RETRIES = 2;

/**
 * Find the I/O Schema of the run shown, from the tags of its run request
 * @returns The schema state and the handler of `ecc-run-log-changed`
 */
function useRunSchema() {
    const [runSchema, setRunSchema] = useState<RunSchema>({ state: "none" });
    // the run log is reported again on every refresh: load once per source
    const loaded = useRef<string | null>(null);
    const retries = useRef(0);
    const failed = useRef<string | null>(null);
    // the latest load: an older one that ends later is dropped, also when
    // the source returned to the same key meanwhile
    const generation = useRef(0);

    const onRunLog = useCallback((event: Event) => {
        const { runLog } = (event as CustomEvent<{ runLog?: unknown }>).detail;
        const request = (runLog as { request?: { tags?: unknown } } | null)
            ?.request;
        const provenance = provenanceFromTags(request?.tags);
        const key = JSON.stringify(provenance);
        if (key === loaded.current) return;
        if (key !== failed.current) retries.current = 0;
        loaded.current = key;
        if (provenance === null) {
            setRunSchema({ state: "none" });
            return;
        }
        const mine = ++generation.current;
        runSchemaState(provenance).then((next) => {
            // a newer run log may have named another source meanwhile
            if (generation.current !== mine || loaded.current !== key) return;
            setRunSchema(next);
            // the next run logs (refreshes) try a failed load again, a
            // few times, for errors that pass
            if (next.state === "failed" && retries.current < SCHEMA_RETRIES) {
                retries.current += 1;
                failed.current = key;
                loaded.current = null;
            }
        });
    }, []);

    return { runSchema, onRunLog };
}

/** The run element's method that loads the run again, in place */
type RefreshableRun = Element & { refresh?: () => Promise<void> };

/**
 * Load the run of the run element again: on a timer while the run hasn't
 * ended, and on request (the Refresh button)
 * @returns A ref for the element's container, the handler of
 *   `ecc-run-log-changed`, the function that loads the run again and
 *   whether the run has ended, so that loading it again is pointless
 */
function useRunRefresh() {
    const container = useRef<HTMLDivElement>(null);
    const [state, setState] = useState<unknown>(undefined);

    const refresh = useCallback(() => {
        const element = container.current?.querySelector(
            "ecc-client-ga4gh-wes-run",
        ) as RefreshableRun | null | undefined;
        // the element shows why a refresh failed
        element?.refresh?.().catch(() => undefined);
    }, []);

    const onRunLog = useCallback((event: Event) => {
        const { runLog } = (event as CustomEvent<{ runLog?: unknown }>).detail;
        setState((runLog as { state?: unknown } | null)?.state);
    }, []);

    useEffect(() => {
        if (!refreshesRun(state)) return;
        const timer = setInterval(refresh, RUN_REFRESH_MS);
        return () => clearInterval(timer);
    }, [state, refresh]);

    return { container, onRunLog, refresh, ended: isFinalRunState(state) };
}

/**
 * One run of one service, with the schema state of that run: keyed by
 * both, so another run starts without the previous run's schema
 * @param props.provider The service's WES provider
 * @param props.runId ID of the run
 * @param props.outputProvider Fetches its output files
 */
function RunView({
    provider,
    runId,
    outputProvider,
}: {
    provider: TokenWesProvider;
    runId: string;
    outputProvider?: RunFilesOutputProvider;
}) {
    const { runSchema, onRunLog } = useRunSchema();
    const refresher = useRunRefresh();
    const onRunLogChanged = useCallback(
        (event: Event) => {
            onRunLog(event);
            refresher.onRunLog(event);
        },
        [onRunLog, refresher.onRunLog],
    );
    return (
        <>
            <div className="flex items-start justify-between gap-2">
                <RunSchemaNotice runSchema={runSchema} />
                {/* runs that haven't ended are also loaded again on a
                timer (`RUN_REFRESH_MS`); shown, too, while the state isn't
                known, e.g. after the run failed to load */}
                {refresher.ended ? null : (
                    <Button
                        variant="outline"
                        size="sm"
                        className="ml-auto"
                        onClick={refresher.refresh}
                    >
                        <RefreshCw />
                        Refresh
                    </Button>
                )}
            </div>
            <div ref={refresher.container}>
                <ECCClientGa4ghWesRun
                    provider={provider}
                    runId={runId}
                    onEccRunLogChanged={onRunLogChanged}
                    outputProvider={outputProvider}
                    ioSchema={
                        runSchema.state === "loaded"
                            ? runSchema.schema
                            : undefined
                    }
                />
            </div>
        </>
    );
}

/**
 * Says why the outputs are shown without the hints of the run's schema
 * @param props.runSchema The schema state
 */
function RunSchemaNotice({ runSchema }: { runSchema: RunSchema }) {
    const text =
        runSchema.state === "uploaded"
            ? "This run was started from an uploaded I/O Schema, which Krini can't find again: its outputs are shown as the service reports them."
            : runSchema.state === "missing"
              ? "The tool registry has no I/O Schema for this run's tool version (any more): its outputs are shown as the service reports them."
              : runSchema.state === "failed"
                ? `The I/O Schema of this run can't be loaded (${runSchema.message}): its outputs are shown as the service reports them. To try again, reload the page.`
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

    // a link to a service that the selector hides; one that fails for now
    // is tried, as the task or run may still be readable
    const blocked = linked?.browserAccess === "refused";

    useEffect(() => {
        if (linked && !blocked && linked.url !== selectedServer)
            setSelectedServer(linked.url);
    }, [linked, blocked, selectedServer, setSelectedServer]);

    if (serviceId && serversLoaded && !linked) {
        return (
            <p className="p-4 text-sm text-muted-foreground text-center">
                The service of this run isn't in the list of WES instances.
            </p>
        );
    }

    if (blocked) {
        return (
            <p className="p-4 text-sm text-muted-foreground text-center">
                The service of this run is {BROWSER_UNREACHABLE_REASON}.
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
            <RunView
                key={`${selectedServer} ${runId}`}
                provider={wesProvider}
                runId={runId}
                outputProvider={outputProvider}
            />
        </div>
    );
}
