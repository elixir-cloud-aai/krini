/**
 * Labels of the services in the TES and WES selectors, which tell apart
 * services of the same name (e.g. one implementation run by several
 * organizations)
 */

/** What the selectors need of a registry entry */
type ServiceEntry = {
    /** ID of the service in the registry */
    id: string;
    /** Organization that runs the service, if the entry names one */
    organization?: { name?: string };
};

/**
 * The second line of a service in the selectors: the organization that
 * runs it, and its ID
 * @param service The registry entry of the service
 * @returns "<organization> · <id>", or only the one of the two that the
 *   entry names as text
 */
export function serviceDetails(service: ServiceEntry): string {
    // registry entries reach the selectors unchecked
    const name: unknown = service.organization?.name;
    const organization = typeof name === "string" ? name.trim() : "";
    const id: unknown = service.id;
    return [organization, typeof id === "string" ? id : ""]
        .filter(Boolean)
        .join(" · ");
}
