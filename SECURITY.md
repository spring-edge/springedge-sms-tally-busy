# Security

Please report security problems privately to **contact@springedge.com**, not in a public issue. We reply within a few working days.

Notes on how the connector handles your data:

- The API key is read from `config.json` or the `SPRINGEDGE_API_KEY` environment variable. Keep `config.json` readable only by the account that runs the connector.
- Requests go to `https://web.springedge.com` over HTTPS as POST, so the key never appears in a URL.
- `connector.log` holds counts and errors only, never customer names, numbers or the API key.
- The connector only reads from Tally (XML port on `localhost`) and BUSY (export files). Do not expose Tally's port to the network.
