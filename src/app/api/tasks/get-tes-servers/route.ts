import { NextResponse } from "next/server";
import { TES_REQUEST, withBrowserAccess } from "@/lib/browser-access";
import {
    allowedServiceUrl,
    fetchRegistryServices,
    type RegistryService,
} from "@/lib/registry";

const REGISTRY_ERROR = {
    error: "Unable to fetch the service registry.",
} as const;

export async function GET() {
    try {
        const services = await fetchRegistryServices();

        const tesServices = services
            .filter(
                (service) =>
                    service?.type?.artifact === "tes" ||
                    service?.type?.artifact === "tes-gateway",
            )
            .map((service) => ({
                ...service,
                url: allowedServiceUrl(service.url),
            }))
            .filter(
                (service): service is RegistryService & { url: string } =>
                    service.url !== null,
            );

        // the components call the selected service from the browser
        return NextResponse.json(
            await withBrowserAccess(tesServices, TES_REQUEST),
        );
    } catch {
        return NextResponse.json(REGISTRY_ERROR, { status: 502 });
    }
}
