/**
 * The page served at `/`. Anyone who finds this hostname in a firewall log or
 * in the source should be able to read, on the page itself, what it collects
 * and how long it keeps it. Plain HTML with inline CSS: no fonts, no scripts,
 * no third party requests, so reading it costs the reader nothing.
 */
export const ROOT_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Axon usage pings</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
:root { color-scheme: light dark; }
body { font: 16px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif; max-width: 42rem; margin: 3rem auto; padding: 0 1.25rem; color: #1a1a23; background: #faf9f7; }
h1 { font-size: 1.5rem; margin-bottom: 1.5rem; }
code { background: rgba(0, 0, 0, 0.07); padding: 0 0.2rem; border-radius: 3px; }
a { color: #2f6f5e; }
@media (prefers-color-scheme: dark) {
  body { color: #e7e5e4; background: #13131a; }
  code { background: rgba(255, 255, 255, 0.09); }
  a { color: #a7d7c5; }
}
</style>
</head><body>
<h1>Axon usage pings</h1>
<p>This endpoint receives the optional daily usage report that an admin of an <a href="https://github.com/skarL007/axon">Axon</a> server can switch on. It arrives as one <code>POST /v1/ping</code> per day. It is off on every instance until somebody turns it on, and switching it off stops it for good.</p>
<p>One report carries a random id for the instance, the day, the Axon version, and counts rounded to two significant digits: registered and active users, users per client kind, spaces, channels, messages, stored megabytes, whether voice and federation are on, and how many peers the instance has. The country reported by the edge proxy may be recorded alongside the ping.</p>
<p>What a report never carries: your domain, the name of your instance, any user name, any e-mail address, any message, any file name, your federation instance id, and any timestamp finer than a calendar day. Client IP addresses are never stored; they are used only as the rate-limiter key.</p>
<p>Rows are automatically deleted 90 days after their day. Only aggregate counts are ever published, never a single instance.</p>
<p>The exact payload, the code that builds it and the reason each field is in it: <a href="https://github.com/skarL007/axon/blob/main/docs/systems/telemetry.md">docs/systems/telemetry.md</a>. The source of this receiver: <a href="https://github.com/skarL007/axon/tree/main/scripts/telemetry-receiver">scripts/telemetry-receiver</a>.</p>
</body></html>`;
