const ideogramApiKeyStorage = "ideogram-playground.ideogram-api-key.v1";

export function readIdeogramApiKey() {
  try { return localStorage.getItem(ideogramApiKeyStorage)?.trim() ?? ""; }
  catch { return ""; }
}

export function writeIdeogramApiKey(value: string) {
  const key = value.trim();
  if (key && !/^[!-~]{1,500}$/.test(key)) throw new Error("Enter a valid Ideogram API key.");
  if (key) localStorage.setItem(ideogramApiKeyStorage, key);
  else localStorage.removeItem(ideogramApiKeyStorage);
  window.dispatchEvent(new Event("ideogram-key-changed"));
  return key;
}
