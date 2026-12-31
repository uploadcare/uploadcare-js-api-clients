/** The host of `url`, without the final dot that DNS (`example.com.`) allows. */
export const hostnameOf = (url: string) =>
  new URL(url).hostname.replace(/\.$/, '')
