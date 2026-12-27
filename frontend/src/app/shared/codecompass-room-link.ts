/** Only links to the public CodeCompass viewer are made clickable in room chat.
 * No general linkification, navigation, credentials, query strings or room state.
 * The receiver still explicitly chooses whether to open the link.
 */
export function codecompassRoomLink(text: string): string | null {
  if (typeof text !== "string" || text.length > 1500 || text !== text.trim() || /[\u0000-\u001f\u007f]/u.test(text) || !/^https:\/\/webrtc\.ananta\.de\/codecompass\/(?:lean-3d\.html)?(?:#.*)?$/u.test(text)) return null;
  let url: URL;
  try { url = new URL(text); } catch { return null; }
  if (url.origin !== "https://webrtc.ananta.de" || url.username || url.password || url.search) return null;
  if (!url.hash || ["#guide", "#zeta", "#overlay", "#analysis"].includes(url.hash)) return url.href;
  if (!url.hash.startsWith("#analysis?node=")) return null;
  const params = new URLSearchParams(url.hash.slice("#analysis?".length));
  const keys: string[] = [];
  params.forEach((_value, key) => keys.push(key));
  const node = params.get("node");
  if (keys.length !== 1 || keys[0] !== "node" || !node || node.length > 512) return null;
  // Lean public source IDs have file/lemma/definition prefixes. Reject opaque
  // bearer/query/fragment-like payloads instead of silently forwarding them.
  if (!/^(?:lean|file):[\p{L}\p{N}\p{M}_./:'-]+$/u.test(node) || node.includes("..") || !node.includes(".lean")) return null;
  return url.origin + "/codecompass/#analysis?" + new URLSearchParams({ node }).toString();
}
