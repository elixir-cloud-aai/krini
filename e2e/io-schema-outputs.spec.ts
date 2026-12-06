/**
 * @description Run outputs with I/O Schema hints (krini#132): Krini records
 * where a run's I/O Schema came from in the run's tags, finds the schema
 * again from them, and the run view shows the outputs by the schema's
 * titles and descriptions. Runs from uploaded schemas show their outputs
 * as the service reports them, and say why
 */
import {
    accessToken,
    addWesRun,
    expect,
    login,
    test,
    wesRequests,
} from "./fixtures";
import { mockHttpsPort } from "./settings";

const trsUrl = `https://127.0.0.1:${mockHttpsPort}/ga4gh/trs/v2`;
const tags = {
    "io_schema.source": "trs",
    "io_schema.trs_url": trsUrl,
    "io_schema.tool_id": "io-schema-word-count",
    "io_schema.version_id": "1.0.0",
    "io_schema.descriptor_type": "CWL",
};
const request = {
    workflow_url: `${trsUrl}/tools/io-schema-word-count/versions/1.0.0/PLAIN_CWL/descriptor/wc.cwl`,
    workflow_type: "CWL",
    workflow_type_version: "v1.2",
};
const count = "https://example.org/runs/run-io/count.txt";
const wesUrl = `https://127.0.0.1:${mockHttpsPort}/ga4gh/wes/v1`;

test.describe("members", () => {
    test.beforeEach(async ({ page }) => {
        await login(page);
    });

    test("see the outputs of a run by its I/O Schema", async ({ page }) => {
        await addWesRun({
            run_id: "run-io",
            state: "COMPLETE",
            request: { ...request, tags },
            outputs: { count },
        });
        await page.goto(
            "/dashboard/workflows/details?id=run-io&service=mock-wes",
        );
        await page.getByRole("tab", { name: /Outputs/ }).click();
        // the output's title and description come from the schema
        await expect(page.getByText("Count", { exact: true })).toBeVisible();
        await expect(
            page.getByText(
                "The count and the name of the file, as wc prints them.",
            ),
        ).toBeVisible();
    });

    test("download an output through the service's run-files route", async ({
        page,
    }) => {
        const token = await accessToken(page);
        const key = "outputs/count.txt";
        await addWesRun({
            run_id: "run-files",
            state: "COMPLETE",
            request: { ...request, tags },
            outputs: { count: `${wesUrl}/runs/run-files/files/${key}` },
        });
        await page.goto(
            "/dashboard/workflows/details?id=run-files&service=mock-wes",
        );
        await page.getByRole("tab", { name: /Outputs/ }).click();
        const download = page.waitForEvent("download");
        await page.getByRole("button", { name: /^Download / }).click();
        const file = await download;
        expect(new URL(file.url()).pathname).toBe(`/storage/run-files/${key}`);
        // the storage got no token
        expect(await wesRequests()).toContainEqual(
            expect.objectContaining({
                path: `/storage/run-files/${key}`,
                authorization: null,
            }),
        );
        // the link came from the route, asked with the user's token
        expect(await wesRequests()).toContainEqual(
            expect.objectContaining({
                method: "GET",
                path: `/runs/run-files/files/${key}`,
                authorization: `Bearer ${token}`,
            }),
        );
    });

    test("see why the outputs of a run from an uploaded schema have no hints", async ({
        page,
    }) => {
        await addWesRun({
            run_id: "run-upload",
            state: "COMPLETE",
            request: {
                ...request,
                tags: { ...tags, "io_schema.source": "upload" },
            },
            outputs: { count },
        });
        await page.goto(
            "/dashboard/workflows/details?id=run-upload&service=mock-wes",
        );
        await expect(page.getByRole("status")).toContainText(
            "uploaded I/O Schema",
        );
        await page.getByRole("tab", { name: /Outputs/ }).click();
        await expect(
            page.getByText(
                "The count and the name of the file, as wc prints them.",
            ),
        ).toHaveCount(0);
    });
});
