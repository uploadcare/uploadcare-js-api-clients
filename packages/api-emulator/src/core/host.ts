/** `host` in one spelling: DNS takes a final dot (`example.com.`) and any case. */
export const normalizeHost = (host: string) =>
  host.toLowerCase().replace(/\.$/, '')

export const hostnameOf = (url: string) => normalizeHost(new URL(url).hostname)
