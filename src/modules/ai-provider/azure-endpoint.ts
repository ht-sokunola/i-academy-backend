/**
 * The hosts Azure OpenAI is served from, one label in front for the resource name.
 * https://learn.microsoft.com/en-us/azure/foundry/openai/api-version-lifecycle
 */
const AZURE_OPENAI_HOST =
  /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?\.(?:openai\.azure\.com|services\.ai\.azure\.com)$/;

/**
 * The origin of an Azure OpenAI address someone typed, or null when it is anything else. The
 * server calls this address, so only https on Azure's own host names is let through: never an
 * IP address, an internal name, a port or a sign-in in the URL. A pasted path is dropped.
 */
export function azureOrigin(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  const plain = url.protocol === 'https:' && !url.port && !url.username && !url.password;
  return plain && AZURE_OPENAI_HOST.test(url.hostname) ? url.origin : null;
}
