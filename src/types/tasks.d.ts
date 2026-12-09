import type { BrowserAccess } from "@/lib/service-availability";

export type TESServer = {
    contactUrl: string;
    createdAt: string;
    description: string;
    documentationUrl: string;
    environment: string;
    id: string;
    name: string;
    organization: Organization;
    type: Type;
    updatedAt: string;
    url: string;
    version: string;
    /** Whether the user's browser can call the service (CORS): `ok` (or
     * not checked, or no answer): selectable; `unavailable` (the check
     * failed for now): shown greyed out; `refused`: hidden from the
     * selectors. Missing in answers of older versions (e.g. during a
     * rolling update): selectable */
    browserAccess?: BrowserAccess;
};

interface Organization {
    name: string;
    url: string;
}

interface Type {
    artifact: string;
    group: string;
    version: string;
}
