export function createMeteredRelayResolver() {
  const domain = process.env.METERED_TURN_DOMAIN?.trim().toLowerCase();
  const apiKey = process.env.METERED_TURN_API_KEY?.trim();
  if (!domain || !/^[a-z0-9-]+\.metered\.live$/.test(domain) || !apiKey) {
    return async () => [];
  }

  const endpoint = new URL(`https://${domain}/api/v1/turn/credentials`);
  endpoint.searchParams.set("apiKey", apiKey);

  async function fetchRelayServers() {
    try {
      const response = await fetch(endpoint, {
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) {
        console.warn("Metered TURN request returned status", response.status);
        return [];
      }

      const entries = await response.json();
      if (!Array.isArray(entries)) return [];

      return entries.flatMap((entry) => {
        const { urls, username, credential } = entry ?? {};
        const turnUrls = (Array.isArray(urls) ? urls : [urls]).filter(
          (url) => typeof url === "string" && /^turns?:/i.test(url)
        );
        if (!turnUrls.length || typeof username !== "string" || !username ||
            typeof credential !== "string" || !credential) return [];
        return [{ urls: turnUrls, username, credential }];
      });
    } catch {
      console.warn("Metered TURN request failed");
      return [];
    }
  }

  let cachedRequest;
  let refreshAt = 0;
  return () => {
    if (Date.now() >= refreshAt) {
      refreshAt = Date.now() + 60_000;
      cachedRequest = fetchRelayServers();
    }
    return cachedRequest;
  };
}
