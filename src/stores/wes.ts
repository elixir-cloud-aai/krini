import { create } from "zustand";
import type { WESServer } from "@/types/workflows";

interface WESStore {
    selectedServer: string | null;
    setSelectedServer: (server: string) => void;

    servers: WESServer[];
    serversLoaded: boolean;
    setServers: (servers: WESServer[]) => void;
    getIdByServerURL: (id: string) => string | undefined;
}

export const useWESStore = create<WESStore>((set, get) => ({
    selectedServer: null,
    setSelectedServer: (selectedServer) => set({ selectedServer }),

    servers: [],
    serversLoaded: false,
    // a selected service that is no longer offered is deselected; one
    // that fails for now stays selected (it may come back)
    setServers: (servers) =>
        set((state) => ({
            servers,
            serversLoaded: true,
            selectedServer: servers.some(
                (server) =>
                    server.url === state.selectedServer &&
                    server.browserAccess === "refused",
            )
                ? null
                : state.selectedServer,
        })),
    getIdByServerURL: (url) =>
        get().servers.find((server) => server.url === url)?.id,
}));
