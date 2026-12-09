"use client";

import { LoaderCircle } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
    Select,
    SelectContent,
    SelectGroup,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { useRecheck } from "@/hooks/use-recheck";
import { UNAVAILABLE_REASON } from "@/lib/service-availability";
import { serviceDetails } from "@/lib/service-label";
import { useTESStore } from "@/stores/tes";

function TESServerList() {
    const servers = useTESStore((state) => state.servers);
    const serversLoaded = useTESStore((state) => state.serversLoaded);
    const setServers = useTESStore((state) => state.setServers);

    const selectedServer = useTESStore((state) => state.selectedServer);
    const setSelectedServer = useTESStore((state) => state.setSelectedServer);

    const [loading, setLoading] = useState(!serversLoaded);

    // services that refuse the browser (CORS) aren't offered at all
    const offered = servers.filter(
        (server) => server.browserAccess !== "refused",
    );

    // services that fail for now are asked again; only the answer to the
    // latest request is applied
    const latest = useRef(0);
    const reload = useCallback(async () => {
        const request = ++latest.current;
        try {
            const res = await fetch("/api/tasks/get-tes-servers");
            const data: unknown = res.ok ? await res.json() : null;
            if (Array.isArray(data) && request === latest.current)
                setServers(data);
        } catch {
            // the next attempt follows in a minute
        }
    }, [setServers]);
    useRecheck(
        offered.some((server) => server.browserAccess === "unavailable"),
        reload,
    );

    useEffect(() => {
        if (serversLoaded) {
            setLoading(false);
            return;
        }

        let cancelled = false;
        async function fetchServers() {
            try {
                const res = await fetch("/api/tasks/get-tes-servers");

                if (!res.ok) {
                    if (res.status === 401) {
                        toast.error(
                            "Login to fetch TES servers from registry.",
                        );
                    } else {
                        toast.error("Failed to fetch TES servers.");
                    }
                    return;
                }

                const data = await res.json();

                if (!Array.isArray(data)) {
                    throw new Error("Invalid TES server response");
                }

                if (!cancelled) {
                    setServers(data);
                }
            } catch {
                if (!cancelled) {
                    toast.error("Failed to fetch TES servers.");
                }
            } finally {
                if (!cancelled) {
                    setLoading(false);
                }
            }
        }

        void fetchServers();

        return () => {
            cancelled = true;
        };
    }, [serversLoaded, setServers]);

    if (loading) {
        return (
            <div className="flex h-10 items-center gap-2 text-sm text-muted-foreground">
                <LoaderCircle className="size-4 animate-spin" />
                Loading TES instances...
            </div>
        );
    }

    return (
        <Select
            value={selectedServer}
            onValueChange={(value) => {
                if (value != null) setSelectedServer(value);
            }}
            items={[
                ...offered.map((server) => ({
                    value: server.url,
                    label: server.name,
                })),
            ]}
        >
            <SelectTrigger>
                <SelectValue placeholder="Select TES Instance" />
            </SelectTrigger>

            <SelectContent
                side="bottom"
                align="start"
                sideOffset={4}
                className="min-w-87.5 max-w-[min(90vw,480px)]"
            >
                <SelectGroup>
                    {offered.map((server) => (
                        <SelectItem
                            key={server.id}
                            value={server.url}
                            disabled={server.browserAccess === "unavailable"}
                        >
                            <div className="flex flex-col min-w-0">
                                <span
                                    className="block truncate font-medium"
                                    title={server.name}
                                >
                                    {server.name}
                                </span>
                                {serviceDetails(server) && (
                                    <span
                                        className="block truncate text-xs text-muted-foreground"
                                        title={serviceDetails(server)}
                                    >
                                        {serviceDetails(server)}
                                    </span>
                                )}
                                {server.browserAccess === "unavailable" && (
                                    <span className="text-xs text-muted-foreground">
                                        {UNAVAILABLE_REASON}
                                    </span>
                                )}
                            </div>
                        </SelectItem>
                    ))}
                </SelectGroup>
            </SelectContent>
        </Select>
    );
}

export { TESServerList };
