# Running the admin for real data

Nothing in this file is provisioned. DNS, certificates, IAM roles, and the Google client stay for a later explicit yes.

## Process

The admin is one Node process. GitHub Pages cannot host it. Do not put it on the Gnarly Lambda or Cognito stack. The smallest separate place is one small always-on machine with a persistent disk:

- a platform machine plus a 1 GB volume, or
- one small VPS with Caddy or the platform's TLS in front

Budget a few dollars a month for the smallest always-on machine and about the host's per-GB disk price. Check the current price before creating anything. The Google OAuth client has no charge at this login volume. CloudWatch `GetMetricData` for three Amplify series, cached for an hour, stays inside the free tier for a personal account, but confirm that before enabling it.

## What the process needs

- TLS for `https://admin.naijei.com`
- `HOST=127.0.0.1` when Caddy and Node run on the same machine
- `DATA_FILE` as an absolute path on the persistent disk, for example `/var/lib/naijei-admin/events.ndjson`
- `RETENTION_DAYS` optional, default 400, allowed range 30–800. Older UTC days are removed at startup
- Secrets in the host secret store or a root-only environment file: `SESSION_SECRET`, `GOOGLE_CLIENT_SECRET`, and later `INGEST_KEY` and `VISITOR_HASH_SALT`
- Optional `GOATCOUNTER_API_TOKEN` in the same server environment for visitor statistics
- No secret in the browser bundle

A redeploy that does not keep `DATA_FILE` on a volume will look empty again. That emptiness is missing storage, not a traffic measurement.

## Lightsail environment and restart

For a systemd deployment, identify the admin unit and read its `EnvironmentFiles` property to find the actual environment file on that machine. The unit name and absolute file path are deployment settings. For example, if the unit is `naijei-admin.service`:

```sh
systemctl show naijei-admin.service --property=EnvironmentFiles
```

Use `sudoedit` on the listed file and set `GOATCOUNTER_API_TOKEN` there. Keep it root-owned with mode `0600`. If provisioning a new unit, one possible location is `EnvironmentFile=/etc/naijei-admin.env`. After saving the environment file, restart and check the service:

```sh
sudo systemctl restart naijei-admin.service
sudo systemctl is-active naijei-admin.service
```

The signed-in dashboard reads the new token on startup. Select a site in the header to check its statistics access.

## City beacon on Lightsail

Use DB-IP IP to City Lite (GeoIP2-compatible MMDB). Set the following in the same service environment file as `DATA_FILE`:

```dotenv
HOST=127.0.0.1
CITY_TRUST_LOCAL_PROXY=1
CITY_DB_PATH=/var/lib/naijei-admin/dbip-city-lite.mmdb
```

From the deployed `admin/` directory, with Node 22 on `PATH`, run the downloader as a user who can write the destination directory. The Node service user needs read access to the resulting file.

```sh
CITY_DB_PATH=/var/lib/naijei-admin/dbip-city-lite.mmdb ./scripts/download-city-db.sh
sudo systemctl restart naijei-admin.service
```

Rerun monthly. The download is a current-month `.mmdb.gz` from `https://download.db-ip.com/free/`, with a previous-month fallback. The database is about 121 MB uncompressed. Store it on the persistent disk and keep it out of Git. An unset or unreadable database leaves the beacon as a quiet no-op. `${DATA_FILE}.city.ndjson` contains the city pageviews and follows `RETENTION_DAYS`. The file is pruned at startup and on the first accepted write of a new UTC day.

Put Caddy directly in front of the loopback listener. Set the upstream header unconditionally so Caddy replaces any client-supplied value:

```caddyfile
admin.naijei.com {
    reverse_proxy 127.0.0.1:8787 {
        header_up X-City-Client-IP {remote_host}
    }
}
```

Keep Node’s port closed to external traffic. The beacon reads `X-City-Client-IP` only when explicitly enabled and the immediate peer is `127.0.0.1`, `::1`, or IPv4-mapped `127.0.0.1`. Express ignores `X-Forwarded-For`. Caddy’s `{remote_host}` is the address connected to Caddy, so this recipe assumes Caddy receives visitor connections directly. The 120-request-per-minute limit applies to each resolved client address when this header is accepted, or to the immediate peer otherwise.

Keep Caddy access logging off for this virtual host and keep request debug logging off. Caddy can attach request metadata to proxy error logs. On this Lightsail instance, merge the following into the global options block to keep those errors out of the runtime log:

```caddyfile
{
    log default {
        exclude http.log.error
    }
}
```

The data is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Keep the [IP Geolocation by DB-IP](https://db-ip.com) link beside the city list and on the public privacy page. Add the same attribution link to any additional page that uses the results.

## Bedrock visitor summary

Set these in the admin server environment to enable server-side Amazon Bedrock Converse:

```dotenv
BEDROCK_SUMMARY=1
AWS_REGION=us-east-1
BEDROCK_SUMMARY_MODEL=us.amazon.nova-lite-v1:0
```

Only `BEDROCK_SUMMARY=1` is required for opt-in. The other two values shown are the defaults. The AWS SDK for JavaScript v3 uses the default credential chain. Give the Lightsail host a role whose credentials are available to that chain. The browser receives summary text and visitor counts.

The role needs `bedrock:InvokeModel` for the model and the inference profile. Example resource ARNs for the default profile:

```text
arn:aws:bedrock:us-east-1::foundation-model/amazon.nova-lite-v1:0
arn:aws:bedrock:us-east-1:ACCOUNT:inference-profile/us.amazon.nova-lite-v1:0
```

Keep `ACCOUNT` as a placeholder in this document. Use the actual account ID in the host’s policy. The US cross-region profile also needs `bedrock:InvokeModel` on the Nova Lite foundation model in each destination region listed by that profile. Follow the same foundation-model ARN pattern with the corresponding region. Keep the policy scoped to the selected profile and its backing models.

The server caches each site and range summary for an hour. The request contains aggregate counts and sanitized labels. It groups arbitrary page paths and referrers under generic labels. If Bedrock cannot produce a summary, the dashboard shows the available GoatCounter report.

## Hosting request metrics

Optional, off by default. Set all of these together:

```
HOSTING_METRICS=1
AWS_REGION=us-east-1
AWS_EXPECTED_ACCOUNT=402275401617
```

Credentials come from the standard Node provider chain on the server (an instance role is the right production choice). They are not sent to the browser. The adapter queries only:

- `AWS/AmplifyHosting` `Requests`, dimension `App=d3otcaeyemrjvk` (FlashCardApp)
- `AWS/AmplifyHosting` `Requests`, dimension `App=d253xhq1uabld3` (Candate-voter)
- `AWS/AmplifyHosting` `Requests`, dimension `App=d3fmnitnjitx6a` (gnarlynav.com)

It does not query Lambda `Invocations` or `UrlRequestCount`. Those series exist for `gnarly-api` and would double-count the same API activity. SQL Lightsail `sql-workshop` has no verified HTTP history. GitHub Pages for naijei.com, including `/gnarly-land/`, have no request series here. Those sources stay unavailable, with a null total, not a zero.

Queries are capped at 90 UTC days, one `GetMetricData` call, and cached for an hour. A failed or unconfigured source does not become zero and is not added to collector pageviews. A bucket CloudWatch actually returns as 0 stays 0 for that bucket only. Days with no bucket are omitted.

`iam-hosting-metrics.json` is a directly usable identity policy. It is not attached to any role.

The live service authorization reference lists `cloudwatch:GetMetricData` against the `dataset` resource (`arn:aws:cloudwatch:region:account:dataset/DatasetId`) and does not list `cloudwatch:namespace` as a condition key for that action. `cloudwatch:namespace` is documented only for `cloudwatch:PutMetricData`. `AWS/AmplifyHosting` `Requests` is a standard metric, not a CloudWatch dataset, so a `dataset/*` resource does not authorize this call. AWS grants `cloudwatch:Get*` on `Resource: "*"` in the managed `CloudWatchReadOnlyAccess` policy for the same reason. Metric name, namespace, and dimension cannot be limited in IAM for `GetMetricData`. This app's source allowlist is what keeps the query to the three Amplify app ids. The policy limits the call with `aws:RequestedRegion` = `us-east-1`, which is a global condition key the CloudWatch permissions reference allows on CloudWatch actions.

`naijei.com/gnarly` redirects to gnarlynav.com.

## Collector

The public site is not wired to the collector. Adoption notes for a later opt-in are in `adoption.md`.
