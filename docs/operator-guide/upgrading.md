# Upgrading

Krini keeps no data of its own: an upgrade replaces the container image and
restarts it.

## Updating a deployment

1. Read the release notes of every version between yours and the new one
   (the GitHub releases of
   [elixir-cloud-aai/krini](https://github.com/elixir-cloud-aai/krini/releases)):
   they list breaking changes, such as new, renamed or removed settings,
   under "Breaking changes", and every release that changes settings says
   so there.
2. Adapt the settings (see [Configuration](configuration.md)).
3. Pull and [verify](deployment.md#verifying-images) the image of the new
   version, and restart the container with it; with the Helm chart, run
   `helm upgrade` with the chart attached to the new release, which
   deploys its image unless your values set `krini.tag` (remove it, or set
   the new version; see [Helm chart](helm-chart.md#upgrades)), and whose
   values may have changed, too.
4. Go through [Checking a deployment](deployment.md#checking-a-deployment).

Sessions survive an upgrade, as they are in cookies, also while the old
and the new container run side by side (e.g. during the rolling update
of the Helm chart; see [Pods](helm-chart.md#pods)), apart from the
caveat for upgrades from 0.1.0 below.

## From 0.1.0 to the next release

Krini reads run logs and previews of output files through the inline
mode of a WES service's run-files route (see [Run files of WES
services](deployment.md#run-files-of-wes-services)), and asks for the
end of logs with a `Range` header. WES services with a run-files route
should allow `Range` and expose `Content-Range` in their CORS
settings (see [CORS configuration](deployment.md#cors-configuration));
without `Range`, logs above 2 MiB (or the route's limit) aren't shown.
Without the inline mode, previews and logs work only as before, if the
storage allows Krini's origin, and logs only up to 2 MiB.

Krini no longer needs sticky sessions for more than one replica: it
records refresh tokens that the provider rejected in a cookie
(`refresh_rejected`) instead of the memory of each pod (see
[Sessions and logout](login.md#sessions-and-logout)). While pods of 0.1.0
still run (e.g. during the rolling update), a refresh that reaches one of
them can still end the session in a browser without Web Locks, as
before.

Krini now redirects requests at other hosts than that of `APP_ORIGIN` to
`APP_ORIGIN`, by default (see [Several
addresses](deployment.md#several-addresses)). If your deployment serves
other public host names on purpose, set `REDIRECT_TO_APP_ORIGIN=false`
(Helm chart: `config.redirectToAppOrigin: false`) to keep serving them as
they are. A proxy in front of Krini must pass on the `Host` header of the
browser's request.

The task and workflow forms now offer only the TES and WES services that
allow Krini's origin (CORS), by default (see [Browser
check](deployment.md#browser-check)): services that refuse it are
hidden, and services whose check fails for now (a server error, `408`
or `429`) are listed last, greyed out, and can't be selected. Krini's
server checks them with a CORS preflight; services that it can't reach
stay selectable, with a warning in its log (allow that egress where a
network policy restricts it). If services that users could use before
are missing, fix their CORS settings (see [Required CORS
headers](deployment.md#required-cors-headers)), or set
`SERVICE_CORS_CHECK=false` (Helm chart: `config.serviceCorsCheck:
false`) to offer every service as before. While a rolling update runs,
pages and replicas of different versions may meet: then services that
refuse the browser can be listed as selectable until the update is done.

Krini's Content Security Policy no longer allows images from any `https`
origin: on the login page only from the origins of the login providers'
logos, elsewhere from none (see
[Security headers](deployment.md#security-headers)), so that previews of
HTML reports load no remote images. Check each provider's `logo`: it
must be an `https` URL whose host is a domain name or an IPv4 address
and that doesn't redirect to another origin, or a path of a file in the
image's `public/` directory: logos that redirect to another origin or
whose host is an IPv6 address are no longer shown.

The image now runs Krini on Bun 1.4.5, which validates custom root
certificates more strictly. If your deployment trusts a private CA (e.g.
with `NODE_EXTRA_CA_CERTS`), check after the upgrade that Krini still
reaches the services whose certificates that CA signed: some old root
certificates are now rejected, and need to be reissued.

## From the branch images to 0.1.0

Deployments that pull `krini:staging`, `krini:dev` or a `sha-<commit>`
tag should move to a release (see [Branches and
tags](deployment.md#branches-and-tags)); `staging` is no longer updated.
The settings of 0.1.0 are those of the newest `dev` images.

Images built before the provider-agnostic login (krini#70) read the
settings of one LS Login client; 0.1.0 reads the login providers from
`LOGIN_PROVIDERS` (see [Login](login.md)) and ignores the old settings:

| Before | 0.1.0 |
| --- | --- |
| `LS_LOGIN_URL` | `issuer` of the provider: `LS_LOGIN_URL` followed by `/oidc/`, e.g. `https://login.example.org/oidc/` |
| `OIDC_CLIENT_ID` | `clientId` of the provider |
| `OIDC_CLIENT_SECRET` | `clientSecret` of the provider |
| `OIDC_SCOPE` (space-separated) | `scopes` of the provider (a JSON array) |
| — | `groupsClaim`, `computeGroups`, `adminGroups`: without them, nobody can run tasks or workflows (see [Access tiers](login.md#access-tiers)) |
| `OIDC_REDIRECT_URI` | unchanged, now optional (default `<APP_ORIGIN>/auth/api/callback`) |

Krini now reads the provider's endpoints from its discovery document
instead of appending `/oidc/token` to `LS_LOGIN_URL`. The image no longer
ships a login provider's logo: a `logo` of `/ls-login-grey-wide.jpg` in
`LOGIN_PROVIDERS` set an `https` URL instead. Since krini#84,
`APP_ORIGIN` must be the public origin of Krini, as the login sends users
back to it; register `<APP_ORIGIN>/` as post-logout redirect URI with the
provider, too.

Krini no longer appends `/ga4gh/tes/v1` to the URLs of TES services, and
lists only TES services over `https`, as for WES. Before upgrading from a
version with `@elixir-cloud/tes` 1.x, check that the TES entries of your
registry have `https` URLs with the API path, e.g.
`https://tes.example.org/ga4gh/tes/v1`, not only the host (see [Cloud
Registry](deployment.md#cloud-registry)).

## From the Vite app to 0.1.0

Krini 0.1.0 is a rewrite of the earlier Vite app (branch `dev-legacy`) as
a Next.js app with a server of its own. A deployment of the Vite app needs
a new setup rather than an upgrade:

| Vite app | 0.1.0 |
| --- | --- |
| Static files served by Nginx on port `8081` | Next.js server on port `3000` (`PORT`) |
| `VITE_HOST_URI`, built into the image (`.env.production`) | `APP_ORIGIN`, read when the container starts; `VITE_HOST_URI` is gone |
| WES service built into the code | TES and WES services from the Cloud Registry (`CLOUD_REGISTRY_URL`) |
| One login provider client, built into the code, with the implicit flow in the browser | Login providers of `LOGIN_PROVIDERS` (see [Login](login.md)), with the authorization code flow and a client secret on Krini's server: register a client of your own |
| Image built per deployment | One image for all deployments, `docker.io/elixircloud/krini:<version>` |

Set all required settings of [Configuration](configuration.md#settings),
register Krini with the login provider (see [Registering Krini with a login
provider](login.md#registering-krini-with-a-login-provider)), point the port of your
service or route to `3000`, and set up the TES and WES services for Krini's
origin (see [Service configuration](deployment.md#service-configuration)
and [CORS configuration](deployment.md#cors-configuration)).
