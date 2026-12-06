/**
 * The tool registries (GA4GH TRS services) of the service registry, which
 * Krini's server may read tool versions from
 */
import {
    allowedServiceUrl,
    fetchRegistryServices,
    type RegistryService,
} from "@/lib/registry";

/** A tool registry, as the workflow form lists it */
export type TrsServer = { id: string; name: string; url: string };

const text = (value: unknown) => (typeof value === "string" ? value : "");

/**
 * List the TRS services and gateways of the service registry over an
 * allowed URL
 * (`allowedServiceUrl`)
 * @returns The services, in registry order
 * @throws RegistryError If the service registry can't be read
 */
export async function trsServers(): Promise<TrsServer[]> {
    const services = await fetchRegistryServices();
    return services
        .filter(
            (service: RegistryService | null) =>
                service?.type?.artifact === "trs" ||
                service?.type?.artifact === "trs-gateway",
        )
        .map((service) => ({
            id: text(service.id),
            name: text(service.name),
            url: allowedServiceUrl(service.url),
        }))
        .filter((server): server is TrsServer => server.url !== null);
}
