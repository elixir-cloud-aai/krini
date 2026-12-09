import { describe, expect, it } from "vitest";
import { serviceDetails } from "./service-label";

describe("serviceDetails", () => {
    it("names the organization and the service ID", () => {
        expect(
            serviceDetails({
                id: "org.example.tes",
                organization: { name: "Example organization" },
            }),
        ).toBe("Example organization · org.example.tes");
    });

    it.each([
        ["no organization", undefined],
        ["an organization without a name", {}],
        ["a blank organization name", { name: "  " }],
        // registry entries reach the selectors as they are
        ["an organization name that isn't text", { name: 42 }],
        ["an organization that isn't an object", "Example organization"],
    ])("names only the ID with %s", (_, organization) => {
        expect(
            serviceDetails({
                id: "org.example.tes",
                organization: organization as { name?: string },
            }),
        ).toBe("org.example.tes");
    });

    it.each([
        ["an ID that isn't text", { id: 42 }, "Org"],
        ["no ID", {}, "Org"],
    ])("names only the organization with %s", (_, entry, expected) => {
        expect(
            serviceDetails({
                ...(entry as { id: string }),
                organization: { name: "Org" },
            }),
        ).toBe(expected);
    });

    it("is empty without an ID and an organization", () => {
        expect(serviceDetails({ id: { a: 1 } as unknown as string })).toBe("");
    });

    it("trims the organization name", () => {
        expect(
            serviceDetails({ id: "a", organization: { name: " Org " } }),
        ).toBe("Org · a");
    });
});
