/**
 * The tool registries (TRS services) of the service registry, for the
 * workflow form's choice of a tool registry
 */
import { NextResponse } from "next/server";
import { trsServers } from "@/lib/trs-registry";

export async function GET() {
    try {
        return NextResponse.json(await trsServers());
    } catch {
        return NextResponse.json(
            { error: "Unable to fetch the service registry." },
            { status: 502 },
        );
    }
}
