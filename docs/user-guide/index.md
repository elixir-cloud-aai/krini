# User guide

Krini lets you run tasks and workflows on compute services that implement
the GA4GH [Task Execution Service (TES)](https://github.com/ga4gh/task-execution-schemas)
and [Workflow Execution Service (WES)](https://github.com/ga4gh/workflow-execution-service-schemas)
APIs, and follow their runs. It finds the services in the Cloud Registry
that its operator has configured.

## Browsing without login

Opening Krini takes you to the dashboard. Without login, the **Tasks** and
**Workflows** pages list the TES and WES services of the registry that are
served over `https`, and the service info page
shows what a WES service supports (e.g. workflow languages and versions).
Below each service's name, the selectors show the organization that runs
it and its ID in the registry (for example, "Example organization ·
org.example.tes"; only the ID if the registry names no organization), so
services of the same name can be told apart.

Your browser calls the service you choose directly. Services that don't
allow that (for example, services meant to be used only through a
gateway) aren't listed; a link to a task or run on such a service says
that it is "not reachable from the browser". Services that should work
but fail right now are listed last, greyed out, with the note "currently
unavailable", and can't be selected; the page checks them again every
minute, so they come back on their own. Services that Krini couldn't
check (they didn't answer it) stay selectable: your browser may still
reach them. If your deployment offers a
gateway (a service of type `tes-gateway` or `wes-gateway` in the registry),
choose it instead: it forwards your tasks or runs to the services behind
it. Whether Krini checks the services this way is up to your
deployment's operator.

## Logging in

Use **Login** to log in with your deployment's login provider. Krini then sends your access token
to the TES and WES services you use, so that they know who you are;
services that require login accept it only if they trust the deployment's
client (see the
[Operator guide](../operator-guide/deployment.md#service-configuration)).
Your name in the sidebar opens a menu with your e-mail address and
**Logout**.

## Running tasks and workflows

- **Tasks**: choose a TES service, then create a task (container image,
  command, inputs and outputs) and follow the tasks you submitted. **View
  Details** shows a task's state and logs; **Cancel** stops a task that
  hasn't finished. The details page always shows the task on the service
  you listed it from, so you can reload or bookmark it; a link without a
  service uses the selected service, or asks you to choose one. Which
  tasks the list shows depends on the service: a gateway such as proTES
  shows only your own tasks.
- **Workflows**: choose a WES service, then submit a workflow run (workflow
  URL, type and version, parameters) and follow your runs. For a workflow
  with a GA4GH I/O Schema, Krini generates the form for you (see
  [Workflows from I/O Schemas](#workflows-from-io-schemas)).
- **Federated learning**: a federated learning run is a workflow run on a
  WES service that runs federated learning jobs, such as the NVFlare hub
  of [nvflare-wes-testbed](https://github.com/elixir-cloud-aai/nvflare-wes-testbed)
  (workflow type `NVFLARE`, version `2.9`). Choose that service under
  **Workflows**, choose the workflow type `NVFLARE` and version `2.9`,
  enter the name of one of its jobs as the workflow URL (e.g.
  `logreg-fedavg-4`) and the sites as parameters, e.g.
  `{"sites": ["tesk-fi", "tesk-cz", "poiesis-fi", "poiesis-cz"]}`; or use
  the **Federated learning** example. Follow the run to `COMPLETE`; its
  details list the outputs,
  such as the path of the trained global model, which Krini can't
  download yet (see
  [Federated learning](workflow-examples.md#federated-learning)).

To try Krini, use the buttons next to **Use an example:** above the task
or workflow form: one click fills the form with a small example that needs
no inputs, which you can submit as it is or change first. The workflow form
offers only the examples of the workflow languages and versions that the
selected service runs. Your deployment may offer its own examples, or none.
[Examples](workflow-examples.md) describes the built-in ones.

## Workflows from I/O Schemas

!!! warning "Proposal"
    This feature is a proposal (krini#47). It builds on unreleased Cloud
    Components (their I/O Schema integration branch) and may change before
    it is released.

A [GA4GH I/O Schema](https://ga4gh-io-schema.readthedocs.io/) describes
the inputs and outputs of a workflow. With one, you don't need to know the
workflow's type, version or parameter names: Krini shows a form for the
inputs, checks your values as you type, and builds the run request.

1. Choose a WES service.
2. Under **Workflow from a tool registry**, choose a tool registry (the
   GA4GH TRS services and gateways of the service registry) and enter the tool ID and
   version ID of the workflow; **Use the demo workflow**, if your
   deployment offers it, enters those of the demo of the I/O Schema (see
   [I/O Schema demo](workflow-examples.md#io-schema-demo)). If the tool
   version has several workflow types (e.g. CWL and WDL), choose one
   under **Workflow type**; otherwise Krini takes the type that the
   schema names, or the tool version's only one.
3. Choose where the schema comes from: **From the tool registry** (a file
   of type `IO_SCHEMA`, or `ga4gh-io.schema.json` of type `OTHER` next to
   the workflow), **Upload** (a JSON file of at most 1 MiB) or **URL** (an
   `https` URL that allows cross-origin requests, fetched by your browser
   without credentials, which must answer within 15 seconds). An uploaded schema or one by URL can name the
   tool and version itself (`trs_tool_id`, `trs_version_id` of
   `x-ga4gh-workflow`); leave the fields empty to use them.
4. **Load workflow**. The form below then shows the workflow's inputs and
   the workflow that will run (type, version and URL), and says if the
   WES service doesn't run that type or version. Fill in the inputs and
   **Submit Run**; values that the schema or the service don't allow (e.g.
   a file URL with a scheme that the service can't fetch) are shown at
   their input. If you change the registry, tool, version, type or schema
   source afterwards, the form goes back to the plain form until you load
   the new selection, so it never runs another workflow than the panel
   names.

If the tool registries can't be listed, the panel says so and offers
**Try again**; if the service registry lists none, the panel isn't shown.

The workflow runs from the tool registry: its URL is the plain primary
descriptor in TRS. Conquest runs workflows from GitHub repositories only;
for services whose service info names them `Conquest`, Krini takes the
repository, the commit and the main file from the descriptor's source URL
in TRS, so only workflows with a GitHub source at a full commit run there.
File inputs may use the URI schemes that the service lists in its service
info (`supported_filesystem_protocols`). **Use the plain form** goes back
to the form without a schema; without a schema, Krini always uses that
form.

### Outputs of runs from I/O Schemas

A run that Krini starts from an I/O Schema records where the schema came
from in the run's tags: `io_schema.source` (`trs`, `url` or `upload`),
`io_schema.trs_url`, `io_schema.tool_id`, `io_schema.version_id`,
`io_schema.descriptor_type` and, for a schema by URL, `io_schema.url`.
When you open the run's details, Krini finds the schema again from these
tags, from the tool registry or the URL, and the **Outputs** tab shows
each output by its title and description, in the schema's order. Outputs
of runs that didn't complete are marked as partial.

- An **uploaded schema** can't be found again: the run's outputs are
  shown as the WES service reports them, and the page says why.
- If the schema **can't be loaded** (e.g. the tool registry is
  unreachable), the page says so and shows the outputs as reported.
- If the tool registry has **no schema** for the tool version any more,
  the page says so and shows the outputs as reported.
- Runs **without these tags**, such as runs from the plain form, show
  their outputs without titles and descriptions (see
  [Outputs without an I/O Schema](#outputs-without-an-io-schema)).

The tags only help Krini find the schema; they aren't checked, and you
can change them on runs you start yourself.

### Run files: logs, previews and downloads

A WES service can name a run's logs and output files by a run-files
route of its own API, `runs/{run_id}/files/{key}` below its base URL
(Conquest does). Krini reads these files with your token:

- **Downloads:** Krini asks the route, with `Accept: application/json`,
  for a short-lived link to the file in the storage (an answer
  `{"url": ..., "expires_at": ...}`), and your browser downloads the
  file from that link.
- **Copy** on an output file offers **Copy URI**, which copies the
  file's address on the run-files route (it needs your login), and
  **Copy download link**, which copies that short-lived link to the
  file in the storage: it opens in any browser without a login, so
  share it only with people who may see the file. Krini says how long
  the link stays valid and until when, from the route's `expires_at`
  (without it, the expiry is shown as unknown), and
  refuses links that have expired already. The result of a copy shows
  below the action. The menu stays open until you click Copy again,
  click outside it, press Escape or move the focus out of it; only one
  Copy menu is open at a time.
- **Previews** of tables and HTML reports read the file from the
  route's inline mode (`?inline=1`), which sends the file itself. Reports
  are shown only in a sandboxed frame, in which none of their scripts
  run, and with their inline content only: their inline styles and
  images embedded as `data:` URLs. Images, style sheets, fonts and frames
  from other sites aren't loaded; download the report to see it in
  full. A file above
  the service's size limit for the inline mode isn't previewed: the page
  asks you to download it instead.
- **Logs** on the run-files route, in the **Run Log** and **Task Logs**
  tabs, are read from the inline mode too, but only their last 64 KiB,
  from the first full line on (a single long last line is shown cut):
  under a longer log, a note says how much of it is shown, e.g. "Showing
  the last 64 KiB of 204 KiB.", or "Showing only the end of the log." if
  the service doesn't give the log's size.
  **Download** next to each log downloads the whole log, through a link
  as for outputs.
- **Log notes:** standard output and standard error are treated alike.
  A log that a run or task hasn't written yet shows "Log not available
  yet." until it has ended; a stream that an ended run doesn't name shows
  "No standard output." or "No standard error.", a task that never
  started "No output: the task didn't run.", and an empty log "The log
  is empty."
- **Files in task system logs:** URLs of the run's own files on the
  run-files route in a task's system logs (e.g. the task's provenance
  JSON) get **View** and **Download** buttons in the **Task Logs** tab;
  **View** reads the file from the inline mode, **Download** through a
  link as for outputs. URLs of other runs or services aren't offered.

While a run hasn't ended (its state isn't `COMPLETE`, `EXECUTOR_ERROR`,
`SYSTEM_ERROR`, `CANCELED` or `PREEMPTED`), Krini loads it again every
15 seconds: its state, its tasks and the logs that weren't there yet.
**Refresh** above the run loads it again at once; it disappears once the
run has ended, as nothing changes any more. To load an ended run again, for
example after its I/O Schema failed to load, reload the page.

The service and the storage each have 30 seconds to start answering
(reading a large file for a preview may take longer). If the service has
no inline mode (its route answers with a redirect), previews and logs
read the file from the storage link instead, which works only if the
storage allows cross-origin reads; otherwise the page asks you to
download the file. Logs from the storage are shown only up to 2 MiB,
and of those only the end. Outputs named in any other way (e.g.
`s3://` URIs) are shown with their titles, descriptions and URIs only,
and a service whose route answers downloads only with a redirect gets
the message that it offers no download links.

### Outputs without an I/O Schema

For a run without an I/O Schema, such as a run from the plain form, the
**Outputs** tab lists the outputs once the run has ended, if any of them
is a file of the run on the service's run-files route (or a list of
such files), as Snakemake and Nextflow runs often report them. Files get
**Copy** and **Download** buttons; HTML reports (`.html`, `.htm`) are
previewed in the sandboxed frame and tables (`.csv`, `.tsv`, `.tab`) as
a table; other outputs are shown as text or JSON. **Show as JSON**
switches to the outputs as the service reports them, and back. Outputs
of a run that didn't complete carry a note that they may be incomplete.
Files of other runs or services aren't offered: if no output is a file
of the run, or the run hasn't ended, the tab shows the outputs as the
service reports them (JSON).

## Privacy

The privacy notice at `/privacy`, linked from the login page and the
sidebar, describes what Krini processes and which cookies it sets. Without
login, Krini sets no cookies, unless you start a login or change the
sidebar.
