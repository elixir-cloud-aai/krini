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
    /** Whether the user's browser can call the service (CORS); false:
     * shown, but not selectable */
    browserReachable: boolean;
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
