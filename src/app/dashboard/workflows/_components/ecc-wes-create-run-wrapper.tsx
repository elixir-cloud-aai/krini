"use client";
import dynamic from "next/dynamic";
import { useMemo, useRef, useState } from "react";
import { ExampleButtons } from "@/components/shared/example-buttons";
import { useWESProvider } from "@/hooks";
import { withSelfHostedAce } from "@/lib/ace-workers";
import { examplesForService, fillWorkflowForm } from "@/lib/example-forms";
import type { WorkflowExample } from "@/lib/examples";
import {
    allowedSchemesFor,
    engineProfileFor,
    type IoSchemaDemo,
} from "@/lib/io-schema";
import { provenanceTags, withRunTags } from "@/lib/run-schema";
import type { SchemaRun } from "@/lib/schema-run";
import { useWESStore } from "@/stores/wes";
import { IoSchemaSource } from "./io-schema-source";

const ECCClientGa4ghWesCreateRuns = dynamic(
    () =>
        import("@elixir-cloud/wes/react").then(
            (mod) => withSelfHostedAce(mod).ECCClientGa4ghWesRunCreate,
        ),
    {
        ssr: false,
        loading: () => (
            <div className="p-4 text-sm text-muted-foreground">
                Loading task runs...
            </div>
        ),
    },
);

type Props = {
    /** Examples that fill the form (`WORKFLOW_EXAMPLES`) */
    examples?: WorkflowExample[];
    /** The demo of the I/O Schema panel (`ioSchemaDemo`), or none */
    ioSchemaDemo?: IoSchemaDemo | null;
};

export function ECCClientGa4ghWesCreateRunsClient({
    examples = [],
    ioSchemaDemo = null,
}: Props) {
    const { wesProvider } = useWESProvider();
    const selectedServer = useWESStore((state) => state.selectedServer);
    const servers = useWESStore((state) => state.servers);
    const container = useRef<HTMLDivElement>(null);
    // schema mode: the I/O Schema and the TRS tool version to run (#47)
    const [schemaRun, setSchemaRun] = useState<SchemaRun | null>(null);
    const [schemaKey, setSchemaKey] = useState(0);
    // runs from a schema record where it came from, so that the run view
    // can find it again (#132)
    const schemaProvider = useMemo(
        () =>
            wesProvider === null || schemaRun === null
                ? null
                : withRunTags(
                      wesProvider,
                      provenanceTags(schemaRun.provenance),
                  ),
        [wesProvider, schemaRun],
    );

    if (
        selectedServer === null ||
        selectedServer === "" ||
        wesProvider === null
    )
        return (
            <div className="h-full mt-10 gap-2 text-sm text-muted-foreground text-center">
                Please select a WES Server to continue.
            </div>
        );

    const serviceInfo = servers.find(
        (server) => server.url === selectedServer,
    )?.serviceInfo;
    // only the examples of the workflow types and versions that the
    // service runs
    const offered = examplesForService(
        examples,
        serviceInfo?.workflow_type_versions,
    );

    return (
        <div className="space-y-4">
            <IoSchemaSource
                demo={ioSchemaDemo}
                active={schemaRun !== null}
                onLoad={(run) => {
                    setSchemaRun(run);
                    // a new form for each loaded schema
                    setSchemaKey((key) => key + 1);
                }}
                onClear={() => setSchemaRun(null)}
            />
            {schemaRun === null && (
                <ExampleButtons
                    examples={offered}
                    form="workflow"
                    fill={(example) =>
                        fillWorkflowForm(
                            container.current?.querySelector(
                                "ecc-client-ga4gh-wes-run-create",
                            ) ?? null,
                            example.run,
                        )
                    }
                />
            )}
            <div ref={container}>
                {schemaRun === null ? (
                    <ECCClientGa4ghWesCreateRuns
                        key="plain"
                        provider={wesProvider}
                    />
                ) : (
                    <ECCClientGa4ghWesCreateRuns
                        key={`schema-${schemaKey}`}
                        provider={schemaProvider ?? wesProvider}
                        ioSchema={schemaRun.schema}
                        trsToolVersion={schemaRun.trsToolVersion}
                        engineProfile={
                            engineProfileFor(serviceInfo) ?? undefined
                        }
                        allowedSchemes={allowedSchemesFor(serviceInfo)}
                    />
                )}
            </div>
        </div>
    );
}
