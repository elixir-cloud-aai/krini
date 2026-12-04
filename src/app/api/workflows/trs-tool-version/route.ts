/**
 * A tool version of a tool registry, for the workflow form in schema mode
 * (`GET ?trs=<TRS URL>&tool=<tool ID>&version=<version ID>[&type=<type>]
 * [&schema=0]`, the last without the schema):
 * the descriptor type, the TRS tool version reference and the I/O Schema
 * (see `src/lib/trs.ts`). Only tool registries of the service registry are
 * read, so that the route can't be used to reach other hosts.
 */
import { NextResponse } from "next/server";
import { RegistryError } from "@/lib/registry";
import { loadTrsToolVersion, TrsError } from "@/lib/trs";
import { trsServers } from "@/lib/trs-registry";

const headers = { "Cache-Control": "no-store" };
const failure = (status: number, error: string) =>
    NextResponse.json({ error }, { status, headers });

export async function GET(request: Request) {
    const params = new URL(request.url).searchParams;
    const trs = params.get("trs");
    const toolId = params.get("tool");
    const versionId = params.get("version");
    const descriptorType = params.get("type") ?? undefined;
    // `schema=0`: the user brings the schema (upload or URL)
    const withSchema = params.get("schema") !== "0";
    if (!trs || toolId === null || versionId === null) {
        return failure(
            400,
            "Name the tool registry, the tool and the version.",
        );
    }

    try {
        const servers = await trsServers();
        const server = servers.find(
            (candidate) => candidate.url === trs.replace(/\/+$/, ""),
        );
        if (!server) {
            return failure(
                400,
                "The tool registry isn't in the service registry.",
            );
        }
        const result = await loadTrsToolVersion({
            trsUrl: server.url,
            toolId,
            versionId,
            descriptorType,
            withSchema,
        });
        return NextResponse.json(result, { headers });
    } catch (error) {
        if (error instanceof TrsError)
            return failure(error.status, error.message);
        if (error instanceof RegistryError)
            return failure(502, "Unable to fetch the service registry.");
        throw error;
    }
}
