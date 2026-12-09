import { create } from "zustand";
import type { TESServer } from "@/types/tasks";

interface TESStore {
    selectedServer: string | null;
    setSelectedServer: (server: string) => void;

    servers: TESServer[];
    serversLoaded: boolean;
    setServers: (servers: TESServer[]) => void;
}

export const useTESStore = create<TESStore>((set) => ({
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
}));
