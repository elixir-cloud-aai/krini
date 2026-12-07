/**
 * @description Logs and previews of a run's files through the inline mode
 * of the WES service's run-files route (krini#158): the browser reads them
 * from the route with the user's token, as the storage behind it allows
 * no cross-origin reads; logs only their end; HTML only in the sandboxed
 * frame of the Cloud Components, which Krini's Content Security Policy
 * allows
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
const wesUrl = `https://127.0.0.1:${mockHttpsPort}/ga4gh/wes/v1`;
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
    tags,
};

test.describe("members", () => {
    test.beforeEach(async ({ page }) => {
        await login(page);
    });

    test("read a run's logs, a long one by its end", async ({ page }) => {
        const token = await accessToken(page);
        await addWesRun({
            run_id: "run-logs",
            state: "COMPLETE",
            request,
            run_log: {
                stdout: `${wesUrl}/runs/run-logs/files/logs/run.log`,
                stderr: `${wesUrl}/runs/run-logs/files/logs/long.log`,
            },
        });
        await page.goto(
            "/dashboard/workflows/details?id=run-logs&service=mock-wes",
        );
        await page.getByRole("tab", { name: /Run Log/ }).click();
        await expect(page.locator("[data-stdout]")).toHaveAttribute(
            "value",
            "stored run-logs/logs/run.log\n",
        );
        const stderr = page.locator("[data-stderr]");
        await expect(stderr).toHaveAttribute(
            "value",
            /^\[Only the end of the log is shown: the log has \d+ bytes\.\]\nline \d+\n/,
        );
        await expect(stderr).toHaveAttribute("value", /line 20000\n$/);
        // the route's inline mode, with the user's token, for the end
        expect(await wesRequests()).toContainEqual(
            expect.objectContaining({
                method: "GET",
                path: "/runs/run-logs/files/logs/long.log",
                query: "?inline=1",
                range: "bytes=-65537",
                authorization: `Bearer ${token}`,
            }),
        );
    });

    test("see a log once the run has ended, by Refresh", async ({ page }) => {
        const run = {
            run_id: "run-pending",
            request,
            run_log: {
                stdout: `${wesUrl}/runs/run-pending/files/logs/run.log`,
            },
        };
        await addWesRun({ ...run, state: "RUNNING" });
        await page.goto(
            "/dashboard/workflows/details?id=run-pending&service=mock-wes",
        );
        await page.getByRole("tab", { name: /Run Log/ }).click();
        await expect(
            page.getByText("Log not available yet: the run hasn't ended."),
        ).toBeVisible();
        await addWesRun({ ...run, state: "COMPLETE" });
        await page.getByRole("button", { name: "Refresh" }).click();
        await expect(page.locator("[data-stdout]")).toHaveAttribute(
            "value",
            "stored run-pending/logs/run.log\n",
        );
    });

    test("view and download a file that a task's system logs name", async ({
        page,
    }) => {
        const token = await accessToken(page);
        const key = "outputs/provenance/t1.json";
        await addWesRun({
            run_id: "run-prov",
            state: "COMPLETE",
            request,
            task_logs: [
                {
                    id: "t1",
                    name: "count",
                    system_logs: [
                        `provenance: ${wesUrl}/runs/run-prov/files/${key}`,
                        // another run's file isn't offered
                        `other: ${wesUrl}/runs/run-other/files/outputs/x.json`,
                    ],
                },
            ],
        });
        await page.goto(
            "/dashboard/workflows/details?id=run-prov&service=mock-wes",
        );
        await page.getByRole("tab", { name: /Task Logs/ }).click();
        await page.getByText("Click to expand").click();
        const files = page.locator("[data-run-file]");
        await expect(files).toHaveCount(1);
        await files.getByRole("button", { name: "View" }).click();
        await expect(page.locator("[data-run-file-content]")).toHaveAttribute(
            "value",
            /"run": "run-prov"/,
        );
        expect(await wesRequests()).toContainEqual(
            expect.objectContaining({
                path: `/runs/run-prov/files/${key}`,
                query: "?inline=1",
                authorization: `Bearer ${token}`,
            }),
        );
        const download = page.waitForEvent("download");
        await files.getByRole("button", { name: "Download" }).click();
        expect(new URL((await download).url()).pathname).toBe(
            `/storage/run-prov/${key}`,
        );
    });

    test("preview an HTML report in the sandboxed frame", async ({ page }) => {
        const blocked: string[] = [];
        page.on("console", (message) => {
            if (/Content Security Policy/i.test(message.text()))
                blocked.push(message.text());
        });
        const token = await accessToken(page);
        await addWesRun({
            run_id: "run-report",
            state: "COMPLETE",
            request,
            outputs: {
                count: `${wesUrl}/runs/run-report/files/outputs/count.txt`,
                report: `${wesUrl}/runs/run-report/files/outputs/report.html`,
            },
        });
        await page.goto(
            "/dashboard/workflows/details?id=run-report&service=mock-wes",
        );
        await page.getByRole("tab", { name: /Outputs/ }).click();
        const frame = page.locator('iframe[title="Report"]');
        await expect(frame).toHaveAttribute("sandbox", "");
        await expect(
            frame.contentFrame().getByRole("heading", {
                name: "Report of run-report",
            }),
        ).toBeVisible();
        expect(await wesRequests()).toContainEqual(
            expect.objectContaining({
                method: "GET",
                path: "/runs/run-report/files/outputs/report.html",
                query: "?inline=1",
                authorization: `Bearer ${token}`,
            }),
        );
        expect(blocked).toEqual([]);
    });

    test("see that a report above the service's limit is too large to preview", async ({
        page,
    }) => {
        await addWesRun({
            run_id: "run-huge",
            state: "COMPLETE",
            request,
            outputs: {
                count: `${wesUrl}/runs/run-huge/files/outputs/count.txt`,
                report: `${wesUrl}/runs/run-huge/files/outputs/huge.html`,
            },
        });
        await page.goto(
            "/dashboard/workflows/details?id=run-huge&service=mock-wes",
        );
        await page.getByRole("tab", { name: /Outputs/ }).click();
        await expect(
            page.getByText(
                "Can't show the file: the file is too large to preview. Download it instead.",
            ),
        ).toBeVisible();
        await expect(page.locator('iframe[title="Report"]')).toHaveCount(0);
    });
});
