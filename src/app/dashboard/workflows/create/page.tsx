import { Eye } from "lucide-react";
import Link from "next/link";
import { connection } from "next/server";
import { ComputeGate } from "@/components/shared/compute-gate";
import { Button } from "@/components/ui/button";
import { workflowExamples } from "@/lib/examples";
import { ioSchemaDemo } from "@/lib/io-schema";
import {
    ECCClientGa4ghWesCreateRunsClient,
    WESServerList,
} from "../_components";
import { WorkflowValidator } from "../_components/workflow-validator";

/** The form, with the deployment's examples, read at request time */
async function Page() {
    await connection();
    const { examples } = workflowExamples();
    const demo = ioSchemaDemo();

    return (
        <div className="space-y-6">
            <div className="flex flex-col md:flex-row justify-between w-full items-start md:items-center gap-4">
                <div>
                    <h2 className="text-2xl md:text-3xl font-semibold tracking-tight mt-2">
                        Create Workflow
                    </h2>
                    <p className="leading-7 text-sm text-muted-foreground">
                        Define and configure a workflow for execution.
                    </p>
                </div>
                <div className="flex flex-wrap gap-2 justify-end w-full md:w-auto">
                    <WESServerList />
                    <Button className={"px-0"}>
                        <Link
                            href={"/dashboard/workflows"}
                            className={"flex gap-2 items-center h-full px-3"}
                        >
                            View Workflows
                            <Eye size={10} />
                        </Link>
                    </Button>
                </div>
            </div>
            <ComputeGate
                anonymousFallback={
                    <p className="text-sm text-muted-foreground">
                        <Link
                            href="/auth/login"
                            className="font-medium underline underline-offset-4"
                        >
                            Log in
                        </Link>{" "}
                        with compute access to submit workflows.
                    </p>
                }
            >
                <WorkflowValidator>
                    <div className="overflow-hidden px-2">
                        <ECCClientGa4ghWesCreateRunsClient
                            examples={examples}
                            ioSchemaDemo={demo}
                        />
                    </div>
                </WorkflowValidator>
            </ComputeGate>
        </div>
    );
}

export default Page;
